// Gêmeo 360°: malha do marching cubes pintada com as próprias fotos (textura projetiva num shader).
// Cada fragmento é projetado em todas as fotos com a câmera calibrada; vale mais a foto que vê a superfície de frente
// e só conta o pixel que a máscara diz ser carro. Onde nenhuma foto vê o carro, entra a cor média da pintura.
import * as THREE from 'three';

const MAX_VIEWS = 24;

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
      uSelfLight: { value: 0.35 },
      uUsePhotos: { value: 1 },
    };
    this.material = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.05, envMapIntensity: 0.5, transparent: false });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vObj;\nvarying vec3 vObjN;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObj = position;\nvObjN = objectNormal;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vObj;
varying vec3 vObjN;
uniform sampler2D uAtlas;
uniform mat4 uP[${MAX_VIEWS}];
uniform vec3 uCam[${MAX_VIEWS}];
uniform int uCount;
uniform vec2 uGrid;
uniform vec2 uImg;
uniform float uSharp;
uniform vec3 uFallback;
uniform float uSelfLight;
uniform float uUsePhotos;`)
        .replace('#include <map_fragment>', `
vec3 projColor = uFallback;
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
  if (wsum > 1e-3) projColor = mix(uFallback, acc / wsum, clamp(wsum * 8.0, 0.0, 1.0));
}
diffuseColor.rgb *= projColor;`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += projColor * uSelfLight;');
    };
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.group.add(this.mesh);
    this.syncAngle = null;
  }

  setGeometry({ positions, normals }) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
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
    this.uniforms.uSelfLight.value = p.selfLight;
    this.uniforms.uUsePhotos.value = p.texture360 === 'fotos' ? 1 : 0;
    this.material.wireframe = p.wireframe;
  }
}
