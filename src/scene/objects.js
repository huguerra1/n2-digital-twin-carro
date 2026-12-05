// O gêmeo digital: carroceria extrudada do contorno do OpenCV, rodas nas posições do Hough e cor do k-means.
import * as THREE from 'three';
import { buildMesh, decode, encode } from '../vision/carmodel.js';
import { sideProfile } from '../vision/sideprofile.js';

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
    this.car = new THREE.Group(); // gira 180° quando a frente do carro está à esquerda na foto
    this.car.add(this.body);
    this.group.add(this.car);
    this.wheels = [];
    this.growth = 1;
    this.dims = null;
  }

  // plan: polígono, retângulo e rodas em pixels (saída do OpenCV); wheelImages: recorte da foto de cada roda.
  // O perfil lateral do molde sai do contorno medido (src/vision/sideprofile.js), com a frente do lado certo: o molde é
  // montado com a frente em +x e, se na foto ela está à esquerda, o carro gira 180° para a cena mostrar o mesmo lado.
  build(plan, wheelImages, p) {
    const { polygon, rect } = plan;
    if (polygon.length < 3) return;
    const L = p.length;
    const s = L / rect.width; // metros por pixel, assumindo o comprimento informado na interface
    const Hm = rect.height * s;
    const bottom = rect.y + rect.height;
    const toY = (py) => (bottom - py) * s;
    const side = sideProfile(polygon, rect, plan.wheels);
    const flip = side.front === 'left';
    const model = decode(encode({
      x0: 0, z0: 0, yaw: 0, yg: 0, length: 1, width: p.widthRatio, roof: Hm / L,
      // Cantos retos vistos de cima (plan alto): a foto lateral, projetada em plano, não estica em volta das pontas.
      // Sem retrovisor no molde: a foto já mostra o de verdade.
      plan: 9, tumble: 0.8, round: 5, skirt: 0, mirror: 0, ...side.params,
    }));
    model.topFn = side.top;
    model.bottomFn = side.bottom;
    const mesh = buildMesh(model, L);
    const bodyVertices = mesh.tire.indexOf(1);
    const positions = mesh.positions.slice(0, bodyVertices * 3);
    const normals = mesh.normals.slice(0, bodyVertices * 3);
    // UV plano: coluna da foto pela posição ao longo do carro (espelhada se a frente está à esquerda), linha pela altura.
    const uv = new Float32Array(bodyVertices * 2);
    for (let i = 0; i < bodyVertices; i++) {
      const t = positions[i * 3] / L;
      uv[i * 2] = flip ? 0.5 - t : 0.5 + t;
      uv[i * 2 + 1] = positions[i * 3 + 1] / Hm;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    // Faces viradas para o lado recebem a foto (com as janelas de verdade); o resto, a cor da pintura.
    let previous = -1;
    for (let i = 0; i < bodyVertices; i += 3) {
      const sideFacing = Math.abs(normals[i * 3 + 2] + normals[(i + 1) * 3 + 2] + normals[(i + 2) * 3 + 2]) / 3;
      const material = sideFacing > 0.55 ? 0 : 1;
      if (material === previous) geometry.groups[geometry.groups.length - 1].count += 3;
      else geometry.addGroup(i, 3, material);
      previous = material;
    }
    this.body.geometry.dispose();
    this.body.geometry = geometry;
    this.car.rotation.y = flip ? Math.PI : 0;

    // Rodas: no eixo do molde, encostadas na lateral dele (a carroceria afina nas pontas, vista de cima).
    this.#clearWheels();
    const half = (L * p.widthRatio) / 2;
    const planW = (x) => half * Math.max(0, 1 - Math.abs((2 * x) / L) ** model.plan) ** (1 / model.plan);
    const [left, right] = [...plan.wheels.keys()].sort((a, b) => plan.wheels[a].x - plan.wheels[b].x);
    const [front, rear] = flip ? [left, right] : [right, left];
    [[front, L / 2 - model.axleF * L], [rear, -L / 2 + model.axleR * L]].forEach(([i, x]) => {
      const w = plan.wheels[i];
      const r = w.r * s;
      const geo = new THREE.CylinderGeometry(r, r, TIRE_WIDTH, 32);
      geo.rotateX(Math.PI / 2); // eixo da roda ao longo de z
      const rimMat = new THREE.MeshStandardMaterial({ map: canvasTexture(wheelImages[i]), roughness: 0.4, metalness: 0.5 });
      const z = 0.97 * planW(x) - TIRE_WIDTH / 2 + 0.02;
      for (const sgn of [1, -1]) {
        const wheel = new THREE.Mesh(geo, [this.tire, rimMat, rimMat]);
        wheel.position.set(x, toY(w.y), sgn * z);
        wheel.castShadow = true;
        this.car.add(wheel);
        this.wheels.push(wheel);
      }
    });

    const [a, b] = plan.wheels;
    this.dims = { length: L, height: Hm, width: L * p.widthRatio, wheelbase: Math.abs(b.x - a.x) * s, wheelDiameter: (a.r + b.r) * s, front: side.front };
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
      this.car.remove(wheel);
      wheel.geometry.dispose();
      wheel.material[1].map.dispose();
      wheel.material[1].dispose();
    }
    this.wheels = [];
  }
}
