// Cena da bancada de inspeção.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export function createScene(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // o PCFSoftShadowMap saiu do three.js r18x
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.domElement.setAttribute('role', 'img');
  renderer.domElement.setAttribute('aria-label', 'Modelo 3D do veículo. Arraste para girar.');
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();

  // Mapa de ambiente para os reflexos da pintura (clearcoat).
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 100);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.9, 0);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.49;

  // Luzes: hemisférica (céu/chão), direcional com sombra (sol) e pontual de recorte (cor ajustável).
  const hemi = new THREE.HemisphereLight(0xdde8ff, 0x3a3226, 0.6);
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(4, 8, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5 });
  sun.shadow.bias = -0.0004; // sem isso o chão, visto de lado, fica listrado (acne de sombra)
  sun.shadow.normalBias = 0.02;
  const rim = new THREE.PointLight(0x58a6ff, 25, 20);
  rim.position.set(-4, 3, -3);
  scene.add(hemi, sun, rim);

  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(3.2, 96),
    new THREE.MeshStandardMaterial({ color: 0x22274e, roughness: 0.88 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const grid = new THREE.Group();
  const ringMaterial = new THREE.MeshBasicMaterial({
    color: 0x8784e5, transparent: true, opacity: 0.58, toneMapped: false,
  });
  for (const [radius, width] of [[2.75, 0.012], [3.15, 0.024], [3.4, 0.012]]) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(radius - width, radius, 96), ringMaterial);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.008;
    grid.add(ring);
  }
  scene.add(grid);

  const views = {
    perspective: [-2.6, 2.35, 5.1],
    side: [0, 1.15, 6.4],
    front: [6.4, 1.15, 0],
    frontLeft: [-6.4, 1.15, 0],
    top: [0, 7.1, 0.015],
  };
  function setView(name, modelLength = 4) {
    controls.target.set(0, 0.80, 0);
    camera.position.fromArray(views[name]);
    camera.position.sub(controls.target).multiplyScalar(Math.max(0.83, modelLength / 4)).add(controls.target);
    controls.update();
  }

  function resize() {
    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    camera.aspect = width / height;
    if (controls.enabled) camera.fov = Math.max(46, 46 / Math.max(camera.aspect, 0.66));
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }

  new ResizeObserver(resize).observe(container);
  resize();
  setView('perspective');
  return { renderer, scene, camera, controls, ground, grid, lights: { hemi, sun, rim }, setView, resize };
}
