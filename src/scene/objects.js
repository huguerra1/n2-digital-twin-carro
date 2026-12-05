// O gêmeo digital: carroceria extrudada do contorno do OpenCV, rodas nas posições do Hough e cor do k-means.
import * as THREE from 'three';
import { buildMesh, decode, encode } from '../vision/carmodel.js';

const TIRE_WIDTH = 0.24;

function canvasTexture(canvas) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export class CarTwin {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    // Laterais (tampas da extrusão) recebem a foto; o resto da carroceria recebe a cor dominante.
    this.side = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.1 });
    this.paint = new THREE.MeshPhysicalMaterial({ color: 0x888888, metalness: 0.4, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.08 });
    this.tire = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 });
    this.glass = new THREE.MeshPhysicalMaterial({ color: 0x111923, roughness: 0.18, metalness: 0.15, clearcoat: 1 });
    this.body = new THREE.Mesh(new THREE.BufferGeometry(), [this.side, this.paint, this.glass]);
    this.body.castShadow = true;
    this.group.add(this.body);
    this.wheels = [];
    this.growth = 1;
    this.dims = null;
  }

  // plan: polígono, retângulo e rodas em pixels (saída do OpenCV); wheelImages: recorte da foto de cada roda.
  build(plan, wheelImages, p) {
    const { polygon, rect } = plan;
    if (polygon.length < 3) return;
    const L = p.length;
    const s = L / rect.width; // metros por pixel, assumindo o comprimento informado na interface
    const Hm = rect.height * s;
    const bottom = rect.y + rect.height;
    const width = L * p.widthRatio;
    const toX = (px) => (px - rect.x) * s - L / 2;
    const toY = (py) => (bottom - py) * s;
    const top = (fraction) => {
      const x = rect.x + rect.width * fraction;
      const intersections = [];
      for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i];
        const b = polygon[(i + 1) % polygon.length];
        if ((a[0] <= x && b[0] > x) || (b[0] <= x && a[0] > x)) {
          intersections.push(a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]));
        }
      }
      return intersections.length ? Math.min(1, Math.max(0, (bottom - Math.min(...intersections)) / rect.height)) : 0.55;
    };
    const roof = Array.from({ length: 21 }, (_, i) => top(0.25 + i * 0.025));
    const peak = Math.max(...roof);
    const roofStart = 0.25 + roof.findIndex((v) => v >= peak * 0.95) * 0.025;
    const roofEnd = 0.25 + roof.findLastIndex((v) => v >= peak * 0.95) * 0.025;
    const model = decode(encode({
      x0: 0, z0: 0, yaw: 0, yg: 0, length: 1, width: p.widthRatio, roof: Hm / L,
      clearance: 0.12, nose: top(0.96), hood: top(0.72), cowl: 0.28,
      roofFront: 1 - roofEnd, roofRear: 1 - roofStart, roofDrop: 0.98, deck: 0.90,
      tail: top(0.04), plan: 5, tumble: 0.8, round: 5,
      wheel: (plan.wheels[0].r + plan.wheels[1].r) / (2 * rect.width),
      axleF: (rect.x + rect.width - plan.wheels[1].x) / rect.width,
      axleR: (plan.wheels[0].x - rect.x) / rect.width, skirt: 0,
    }));
    const mesh = buildMesh(model, L);
    const bodyVertices = mesh.tire.indexOf(1);
    const positions = mesh.positions.slice(0, bodyVertices * 3);
    const normals = mesh.normals.slice(0, bodyVertices * 3);
    const uv = new Float32Array(bodyVertices * 2);
    for (let i = 0; i < bodyVertices; i++) {
      uv[i * 2] = positions[i * 3] / L + 0.5;
      uv[i * 2 + 1] = positions[i * 3 + 1] / Hm;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    let previous = -1;
    for (let i = 0; i < bodyVertices; i += 3) {
      const side = Math.abs(normals[i * 3 + 2] + normals[(i + 1) * 3 + 2] + normals[(i + 2) * 3 + 2]) / 3;
      const glass = (mesh.glass[i] + mesh.glass[i + 1] + mesh.glass[i + 2]) / 3;
      const material = side > 0.72 ? 0 : glass > 0 ? 2 : 1;
      if (material === previous) geometry.groups[geometry.groups.length - 1].count += 3;
      else geometry.addGroup(i, 3, material);
      previous = material;
    }
    this.body.geometry.dispose();
    this.body.geometry = geometry;

    this.#clearWheels();
    const z = width / 2 - TIRE_WIDTH / 2 + 0.03;
    plan.wheels.forEach((w, i) => {
      const r = w.r * s;
      const geo = new THREE.CylinderGeometry(r, r, TIRE_WIDTH, 32);
      geo.rotateX(Math.PI / 2); // eixo da roda ao longo de z
      const rimMat = new THREE.MeshStandardMaterial({ map: canvasTexture(wheelImages[i]), roughness: 0.4, metalness: 0.5 });
      for (const side of [1, -1]) {
        const wheel = new THREE.Mesh(geo, [this.tire, rimMat, rimMat]);
        wheel.position.set(toX(w.x), toY(w.y), side * z);
        wheel.castShadow = true;
        this.group.add(wheel);
        this.wheels.push(wheel);
      }
    });

    const [a, b] = plan.wheels;
    this.dims = { length: L, height: Hm, width, wheelbase: Math.abs(b.x - a.x) * s, wheelDiameter: ((a.r + b.r) * s) };
    this.growth = 0;
  }

  setSideImage(canvas) {
    this.side.map?.dispose();
    this.side.map = canvasTexture(canvas);
    this.side.needsUpdate = true;
  }

  setPaint([r, g, b]) {
    this.paint.color.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
  }

  update(dt, p) {
    // Animação de "montagem" depois de cada reconstrução, giro da plataforma e das rodas.
    this.growth = Math.min(1, this.growth + dt * 1.5);
    this.group.scale.y = 1 - (1 - this.growth) ** 3;
    if (p.turntable) this.group.rotation.y += dt * p.turntableSpeed;
    for (const wheel of this.wheels) wheel.rotation.z -= dt * p.wheelSpeed;
    this.side.wireframe = this.paint.wireframe = this.glass.wireframe = p.wireframe;
  }

  #clearWheels() {
    for (const wheel of this.wheels) {
      this.group.remove(wheel);
      wheel.geometry.dispose();
      wheel.material[1].map.dispose();
      wheel.material[1].dispose();
    }
    this.wheels = [];
  }
}
