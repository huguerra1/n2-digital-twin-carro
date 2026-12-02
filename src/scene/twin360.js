// Gêmeo 360°: malha (molde ou escultura) com pintura sólida de carro, na cor que o k-means achou nas fotos (padrão),
// ou pintada com as próprias fotos (textura projetiva num shader).
// Com as fotos, cada fragmento é projetado em todas elas com a câmera calibrada; vale mais a foto que vê a superfície
// de frente e só conta o pixel que a máscara diz ser carro. Onde nenhuma foto vê o carro, entra a cor da pintura e, nas
// rodas, cor de pneu: o GrabCut às vezes deixa o pneu escuro fora da máscara. Nos dois modos, os vidros do molde saem
// pretos e lisos, refletindo o ambiente da cena: nas fotos eles só mostram o reflexo do salão.
import * as THREE from 'three';

const MAX_VIEWS = 24;
// Pintura sólida: o mesmo verniz da carroceria do modo foto. Com as fotos, a superfície fica fosca para não somar um
// segundo reflexo ao que a foto já mostra.
const LOOK = {
  cor: { roughness: 0.35, metalness: 0.4, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1 },
  fotos: { roughness: 0.5, metalness: 0.05, clearcoat: 0, clearcoatRoughness: 0, envMapIntensity: 0.5 },
};

export class Twin360 {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this.uniforms = {
      uAtlas: { value: null },
      uP: { value: Array.from({ length: MAX_VIEWS }, () => new THREE.Matrix4()) },
      uCam: { value: Array.from({ length: MAX_VIEWS }, () => new THREE.Vector3()) },
      uCount: { value: 0 },
      uGrid: { value: new THREE.Vector2(6, 4) },
      uImg: { value: new THREE.Vector2(376, 250) },
      uSharp: { value: 6 },
      uFallback: { value: new THREE.Color(0.5, 0.5, 0.5) },
      uTire: { value: new THREE.Color(0x222222) },
      uGlass: { value: new THREE.Color(0x07090c) },
      uSelfLight: { value: 0.35 },
      uUsePhotos: { value: 1 },
    };
    this.material = new THREE.MeshPhysicalMaterial({ ...LOOK.cor, transparent: false });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float tire;\nattribute float glass;\nvarying vec3 vObj;\nvarying vec3 vObjN;\nvarying float vTire;\nvarying float vGlass;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObj = position;\nvObjN = objectNormal;\nvTire = tire;\nvGlass = glass;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vObj;
varying vec3 vObjN;
varying float vTire;
varying float vGlass;
uniform sampler2D uAtlas;
uniform mat4 uP[${MAX_VIEWS}];
uniform vec3 uCam[${MAX_VIEWS}];
uniform int uCount;
uniform vec2 uGrid;
uniform vec2 uImg;
uniform float uSharp;
uniform vec3 uFallback;
uniform vec3 uTire;
uniform vec3 uGlass;
uniform float uSelfLight;
uniform float uUsePhotos;`)
        .replace('#include <map_fragment>', `
vec3 fallback = mix(uFallback, uTire, vTire);
vec3 projColor = fallback;
if (uUsePhotos > 0.5) {
  vec3 n = normalize(vObjN);
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  for (int i = 0; i < ${MAX_VIEWS}; i++) {
    if (i >= uCount) break;
    float facing = dot(n, normalize(uCam[i] - vObj));
    if (facing <= 0.05) continue;
    vec4 h = uP[i] * vec4(vObj, 1.0);
    if (h.z <= 0.0) continue;
    vec2 px = h.xy / h.z;
    if (px.x < 0.5 || px.y < 0.5 || px.x > uImg.x - 0.5 || px.y > uImg.y - 0.5) continue;
    float fi = float(i);
    vec2 cell = vec2(mod(fi, uGrid.x), floor(fi / uGrid.x));
    vec2 uv = (cell * uImg + px) / (uGrid * uImg);
    vec4 c = texture2D(uAtlas, vec2(uv.x, 1.0 - uv.y)); // pré-multiplicado: c.rgb já vem vezes a máscara
    float w = pow(facing, uSharp);
    acc += c.rgb * w;
    wsum += c.a * w;
  }
  if (wsum > 1e-3) projColor = mix(fallback, acc / wsum, clamp(wsum * 8.0, 0.0, 1.0));
}
float glassMix = smoothstep(-0.5, 0.5, vGlass / max(fwidth(vGlass), 1e-5)); // borda do vidro com antisserrilhado
projColor = mix(projColor, uGlass, glassMix);
diffuseColor.rgb *= projColor;`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(mix(roughnessFactor, 0.2, glassMix), 0.85, vTire);')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - max(vTire, glassMix);')
        .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 1.0 - vTire;\n#endif')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += projColor * uSelfLight;');
    };
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.group.add(this.mesh);
    this.syncAngle = null;
  }

  // tire (1 nas rodas) e glass (positivo nos vidros): um valor por vértice, só o molde tem; sem eles, tudo é carroceria.
  setGeometry({ positions, normals, tire, glass }) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('tire', new THREE.BufferAttribute(tire ?? new Float32Array(positions.length / 3), 1));
    geometry.setAttribute('glass', new THREE.BufferAttribute(glass ?? new Float32Array(positions.length / 3).fill(-1), 1));
    geometry.computeBoundingSphere();
    this.mesh.geometry.dispose();
    this.mesh.geometry = geometry;
  }

  // cameras: [{ P (3×4, metros → pixels), center }]; atlas: canvas com as fotos em grade e a máscara no alfa.
  setPhotos(cameras, atlas, grid, img) {
    this.uniforms.uAtlas.value?.dispose();
    const texture = new THREE.CanvasTexture(atlas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.premultiplyAlpha = true; // evita a franja escura na borda da máscara com filtro linear
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    this.uniforms.uAtlas.value = texture;
    cameras.slice(0, MAX_VIEWS).forEach(({ P, center }, i) => {
      this.uniforms.uP.value[i].set(...P[0], ...P[1], ...P[2], 0, 0, 0, 1);
      this.uniforms.uCam.value[i].set(...center);
    });
    this.uniforms.uCount.value = Math.min(cameras.length, MAX_VIEWS);
    this.uniforms.uGrid.value.set(grid.cols, grid.rows);
    this.uniforms.uImg.value.set(img.width, img.height);
  }

  setPaint([r, g, b]) {
    this.uniforms.uFallback.value.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
  }

  // syncAngle: azimute (rad) que a câmera da cena deve ver de frente, ou null para girar livre.
  update(dt, p) {
    if (this.syncAngle !== null) this.group.rotation.y = this.syncAngle;
    else if (p.turntable) this.group.rotation.y += dt * p.turntableSpeed;
    this.uniforms.uSharp.value = p.sharpness;
    const photos = p.texture360 === 'fotos';
    this.uniforms.uSelfLight.value = photos ? p.selfLight : 0;
    this.uniforms.uUsePhotos.value = photos ? 1 : 0;
    Object.assign(this.material, photos ? LOOK.fotos : LOOK.cor);
    this.material.wireframe = p.wireframe;
  }
}
