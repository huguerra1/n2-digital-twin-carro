// Three.js: renderer, câmera, luzes, chão, controles e o painel que mostra a entrada processada.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export function createScene(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x161b22);
  scene.fog = new THREE.Fog(0x161b22, 14, 30);
  // Mapa de ambiente para os reflexos da pintura (clearcoat).
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(4.5, 2.4, 6.5);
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
  const rim = new THREE.PointLight(0x58a6ff, 25, 20);
  rim.position.set(-4, 3, -3);
  scene.add(hemi, sun, rim);

  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(10, 64),
    new THREE.MeshStandardMaterial({ color: 0x2d333b, roughness: 0.9 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // Painel ao fundo: textura dinâmica (CanvasTexture) com o quadro de entrada e as anotações da análise.
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ toneMapped: false }));
  panel.position.set(0, 2.6, -4.5);
  scene.add(panel);

  function setPanelCanvas(canvas) {
    panel.material.map?.dispose();
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    panel.material.map = texture;
    panel.material.needsUpdate = true;
    const h = 3.2;
    panel.scale.set((h * canvas.width) / canvas.height, h, 1);
    return texture;
  }

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  return { renderer, scene, camera, controls, ground, panel, lights: { hemi, sun, rim }, setPanelCanvas };
}
