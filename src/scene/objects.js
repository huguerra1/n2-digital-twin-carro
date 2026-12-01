// O gêmeo digital: carroceria extrudada do contorno do OpenCV, rodas nas posições do Hough e cor do k-means.
import * as THREE from 'three';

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
    this.body = new THREE.Mesh(new THREE.BufferGeometry(), [this.side, this.paint]);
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
    const bevel = Math.min(0.12, width * 0.08);
    const depth = width - 2 * bevel;
    const toX = (px) => (px - rect.x) * s - L / 2;
    const toY = (py) => (bottom - py) * s + bevel * 0.5;

    const shape = new THREE.Shape(polygon.map(([x, y]) => new THREE.Vector2(toX(x), toY(y))));
    // UV das tampas = posição normalizada no retângulo do carro, então a foto recortada encaixa no contorno.
    const UVGenerator = {
      generateTopUV: (g, v, a, b, c) => [a, b, c].map((i) => new THREE.Vector2((v[i * 3] + L / 2) / L, (v[i * 3 + 1] - bevel * 0.5) / Hm)),
      generateSideWallUV: () => [new THREE.Vector2(0, 0), new THREE.Vector2(1, 0), new THREE.Vector2(1, 1), new THREE.Vector2(0, 1)],
    };
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel * 0.5,
      bevelSegments: 3,
      curveSegments: 1,
      UVGenerator,
    });
    geometry.translate(0, 0, -depth / 2);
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
    this.side.wireframe = this.paint.wireframe = p.wireframe;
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
