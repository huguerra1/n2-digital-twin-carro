// Gêmeo 360°: malha (molde ou escultura) pintada com as próprias fotos (textura projetiva num shader, padrão) ou com
// pintura sólida, na cor que o k-means achou nas fotos.
// Com as fotos, cada fragmento é projetado em todas elas com a câmera calibrada e valem as duas fotos que veem a
// superfície mais de frente. Uma foto só conta se:
// - o ponto está visível nela: um atlas de profundidade, renderizado da posição de cada câmera, diz se outra parte do
//   carro está na frente (sem isso, a roda de um lado aparece pintada na lataria do outro);
// - o pixel é carro na máscara; o alfa do atlas cai perto da borda, para o fundo não vazar na silhueta.
// Onde nenhuma foto vê o carro, entra a cor da pintura e, nas rodas, cor de pneu. Os vidros do molde saem pretos e lisos
// com a pintura sólida e só escurecidos com as fotos, que mostram o reflexo e o interior de verdade.
import * as THREE from 'three';

const MAX_VIEWS = 24;
const BAKE_SIZE = 2048; // textura do GLB exportado

const UNIFORMS_GLSL = `varying vec3 vObj;
varying vec3 vObjN;
varying float vTire;
varying float vGlass;
uniform sampler2D uAtlas;
uniform sampler2D uDepth;
uniform mat4 uP[${MAX_VIEWS}];
uniform vec3 uCam[${MAX_VIEWS}];
uniform int uCount;
uniform vec2 uGrid;
uniform vec2 uImg;
uniform float uSharp;
uniform float uDepthBias;
uniform vec3 uFallback;
uniform vec3 uTire;
uniform vec3 uGlass;
uniform float uGlassMix;
uniform float uGlassShine;
uniform float uSelfLight;
uniform float uUsePhotos;`;

// Cor do ponto (vObj, vObjN, no referencial da malha) tirada das fotos: usada na cena e para assar a textura do GLB.
// Define projColor e glassMix.
const PROJECTION_GLSL = `
vec3 fallback = mix(uFallback, uTire, vTire);
vec3 projColor = fallback;
if (uUsePhotos > 0.5) {
  vec3 n = normalize(vObjN);
  // As duas melhores fotos: cor pré-multiplicada pelo alfa da máscara e pesada pelo ângulo de visão.
  vec4 c1 = vec4(0.0);
  vec4 c2 = vec4(0.0);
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
    uv.y = 1.0 - uv.y;
    float d = texture2D(uDepth, uv).r;
    if (d > 0.0 && h.z > d + uDepthBias) continue; // outra parte do carro está na frente nesta foto
    vec4 c = texture2D(uAtlas, uv) * pow(facing, uSharp);
    if (c.a > c1.a) { c2 = c1; c1 = c; } else if (c.a > c2.a) { c2 = c; }
  }
  vec4 acc = c1 + c2;
  if (acc.a > 1e-4) projColor = mix(fallback, acc.rgb / acc.a, clamp(c1.a * 12.0, 0.0, 1.0));
}
float glassMix = smoothstep(-0.5, 0.5, vGlass / max(fwidth(vGlass), 1e-5)); // borda do vidro com antisserrilhado
projColor = mix(projColor, uGlass, glassMix * uGlassMix);`;
const NEAR = 0.05; // metros: faixa de profundidade do atlas
const FAR = 30;
// Pintura sólida: o mesmo verniz da carroceria do modo foto. Com as fotos, a superfície fica fosca para não somar um
// segundo reflexo ao que a foto já mostra.
const LOOK = {
  cor: { roughness: 0.35, metalness: 0.4, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1 },
  fotos: { roughness: 0.55, metalness: 0.05, clearcoat: 0.3, clearcoatRoughness: 0.2, envMapIntensity: 0.4 },
};

export class Twin360 {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this.uniforms = {
      uAtlas: { value: null },
      uDepth: { value: null },
      uP: { value: Array.from({ length: MAX_VIEWS }, () => new THREE.Matrix4()) },
      uCam: { value: Array.from({ length: MAX_VIEWS }, () => new THREE.Vector3()) },
      uCount: { value: 0 },
      uGrid: { value: new THREE.Vector2(6, 4) },
      uImg: { value: new THREE.Vector2(376, 250) },
      uSharp: { value: 6 },
      uDepthBias: { value: 0.04 },
      uFallback: { value: new THREE.Color(0.5, 0.5, 0.5) },
      uTire: { value: new THREE.Color(0x222222) },
      uGlass: { value: new THREE.Color(0x07090c) },
      uGlassMix: { value: 1 },
      uGlassShine: { value: 1 },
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
${UNIFORMS_GLSL}`)
        .replace('#include <map_fragment>', `${PROJECTION_GLSL}
diffuseColor.rgb *= projColor;`)
        // Vidro liso e envernizado só com a pintura sólida; com as fotos, o reflexo já está na foto (uGlassShine baixo).
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(mix(roughnessFactor, 0.12, glassMix * uGlassShine), 0.85, vTire);')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - max(vTire, glassMix);')
        .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat = mix(material.clearcoat, 1.0, glassMix * uGlassShine) * (1.0 - vTire);\n#endif')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += projColor * uSelfLight * (1.0 - glassMix * 0.6);');
    };
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.group.add(this.mesh);
    this.syncAngle = null;

    // Atlas de profundidade: a malha vista de cada câmera calibrada, com a distância ao longo do eixo óptico (metros).
    // O vértice é projetado com a própria matriz P da foto, então a câmera do three.js não entra.
    this.depthUniforms = { uPv: { value: new THREE.Matrix4() }, uImg: this.uniforms.uImg };
    this.depthMesh = new THREE.Mesh(
      this.mesh.geometry,
      new THREE.ShaderMaterial({
        uniforms: this.depthUniforms,
        side: THREE.DoubleSide,
        vertexShader: `uniform mat4 uPv;
uniform vec2 uImg;
varying float vDepth;
void main() {
  vec4 h = uPv * vec4(position, 1.0);
  vDepth = h.z;
  vec2 px = h.xy / h.z;
  vec2 ndc = vec2(2.0 * px.x / uImg.x - 1.0, 1.0 - 2.0 * px.y / uImg.y);
  float z = (h.z - ${NEAR.toFixed(2)}) / ${(FAR - NEAR).toFixed(2)} * 2.0 - 1.0;
  gl_Position = vec4(ndc * h.z, z * h.z, h.z);
}`,
        fragmentShader: `varying float vDepth;
void main() { gl_FragColor = vec4(vDepth, 0.0, 0.0, 1.0); }`,
      }),
    );
    this.depthMesh.frustumCulled = false;
    this.depthScene = new THREE.Scene();
    this.depthScene.add(this.depthMesh);
    this.depthCamera = new THREE.Camera();
    this.depthTarget = null;
    this.cameras = [];
    this.grid = { cols: 6, rows: 4 };
  }

  // tire (1 nas rodas) e glass (positivo nos vidros): um valor por vértice, só o molde tem; sem eles, tudo é carroceria.
  // uv, bodyTris e mirrorEnd (só o molde): para assar a textura das fotos no GLB.
  setGeometry({ positions, normals, tire, glass, uv, bodyTris, mirrorEnd }) {
    const geometry = new THREE.BufferGeometry();
    if (uv) geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.userData = { bodyTris, mirrorEnd };
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('tire', new THREE.BufferAttribute(tire ?? new Float32Array(positions.length / 3), 1));
    geometry.setAttribute('glass', new THREE.BufferAttribute(glass ?? new Float32Array(positions.length / 3).fill(-1), 1));
    geometry.computeBoundingSphere();
    this.mesh.geometry.dispose();
    this.mesh.geometry = geometry;
    this.depthMesh.geometry = geometry;
    this.depthDirty = true;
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
    this.cameras = cameras.slice(0, MAX_VIEWS);
    this.cameras.forEach(({ P, center }, i) => {
      this.uniforms.uP.value[i].set(...P[0], ...P[1], ...P[2], 0, 0, 0, 1);
      this.uniforms.uCam.value[i].set(...center);
    });
    this.uniforms.uCount.value = this.cameras.length;
    this.uniforms.uGrid.value.set(grid.cols, grid.rows);
    this.uniforms.uImg.value.set(img.width, img.height);
    this.grid = grid;
    this.depthDirty = true;
  }

  // Renderiza o atlas de profundidade (uma célula por câmera, na mesma grade das fotos). Chamado no laço de render
  // quando a malha ou as câmeras mudam.
  #bakeDepth(renderer) {
    const { cols, rows } = this.grid;
    const [W, H] = [this.uniforms.uImg.value.x, this.uniforms.uImg.value.y];
    if (!this.depthTarget || this.depthTarget.width !== cols * W || this.depthTarget.height !== rows * H) {
      this.depthTarget?.dispose();
      this.depthTarget = new THREE.WebGLRenderTarget(cols * W, rows * H, {
        type: THREE.HalfFloatType,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        generateMipmaps: false,
        depthBuffer: true,
      });
    }
    const target = this.depthTarget;
    const previous = { target: renderer.getRenderTarget(), autoClear: renderer.autoClear, color: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha() };
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.autoClear = false;
    this.cameras.forEach(({ P }, i) => {
      this.depthUniforms.uPv.value.set(...P[0], ...P[1], ...P[2], 0, 0, 0, 1);
      const cx = i % cols;
      const cy = Math.floor(i / cols);
      target.viewport.set(cx * W, (rows - 1 - cy) * H, W, H);
      target.scissor.set(cx * W, (rows - 1 - cy) * H, W, H);
      renderer.render(this.depthScene, this.depthCamera);
    });
    target.viewport.set(0, 0, cols * W, rows * H);
    target.scissor.set(0, 0, cols * W, rows * H);
    renderer.autoClear = previous.autoClear;
    renderer.setClearColor(previous.color, previous.alpha);
    renderer.setRenderTarget(previous.target);
    this.uniforms.uDepth.value = target.texture;
  }

  // Textura da carroceria para o GLB: cada texel do mapa UV recebe a cor que o shader tiraria das fotos naquele ponto.
  // Devolve um canvas (null se a malha não tem UV, como a escultura) já com as bordas das ilhas estendidas, para o
  // filtro da textura não puxar o fundo vazio.
  bakeTexture(renderer) {
    const geometry = this.mesh.geometry;
    if (!geometry.getAttribute('uv') || !this.cameras.length) return null;
    if (this.depthDirty) {
      this.#bakeDepth(renderer);
      this.depthDirty = false;
    }
    const S = BAKE_SIZE;
    const target = new THREE.WebGLRenderTarget(S, S, { generateMipmaps: false });
    target.texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.ShaderMaterial({
      uniforms: { ...this.uniforms, uUsePhotos: { value: 1 }, uGlassMix: { value: 0.35 } },
      side: THREE.DoubleSide,
      depthTest: false,
      vertexShader: `attribute float tire;
attribute float glass;
varying vec3 vObj;
varying vec3 vObjN;
varying float vTire;
varying float vGlass;
void main() {
  vObj = position;
  vObjN = normal;
  vTire = tire;
  vGlass = glass;
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`,
      fragmentShader: `${UNIFORMS_GLSL}
void main() {
${PROJECTION_GLSL}
  gl_FragColor = vec4(projColor, 1.0);
  #include <colorspace_fragment>
}`,
    });
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    scene.add(mesh);
    const previous = { target: renderer.getRenderTarget(), color: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha() };
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, new THREE.Camera());
    const pixels = new Uint8Array(S * S * 4);
    renderer.readRenderTargetPixels(target, 0, 0, S, S, pixels);
    renderer.setClearColor(previous.color, previous.alpha);
    renderer.setRenderTarget(previous.target);
    target.dispose();
    material.dispose();
    dilate(pixels, S, 8);
    // A leitura vem de baixo para cima; com flipY (padrão do three.js), v = 0 é a linha de baixo da imagem.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = S;
    const image = new ImageData(S, S);
    for (let y = 0; y < S; y++) image.data.set(pixels.subarray(y * S * 4, (y + 1) * S * 4), (S - 1 - y) * S * 4);
    canvas.getContext('2d').putImageData(image, 0, 0);
    return canvas;
  }

  setPaint([r, g, b]) {
    this.uniforms.uFallback.value.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
  }

  // syncAngle: azimute (rad) que a câmera da cena deve ver de frente, ou null para girar livre.
  update(dt, p, renderer) {
    if (this.syncAngle !== null) this.group.rotation.y = this.syncAngle;
    else if (p.turntable) this.group.rotation.y += dt * p.turntableSpeed;
    const photos = p.texture360 === 'fotos' && this.cameras.length > 0;
    if (photos && this.depthDirty && renderer) {
      this.#bakeDepth(renderer);
      this.depthDirty = false;
    }
    this.uniforms.uSharp.value = p.sharpness;
    this.uniforms.uSelfLight.value = photos ? p.selfLight : 0;
    this.uniforms.uUsePhotos.value = photos ? 1 : 0;
    this.uniforms.uGlassMix.value = photos ? 0.35 : 1;
    this.uniforms.uGlassShine.value = photos ? 0.25 : 1;
    Object.assign(this.material, photos ? LOOK.fotos : LOOK.cor);
    this.material.wireframe = p.wireframe;
  }
}

// Estende as ilhas da textura assada para os texels vazios em volta (alfa 0), `passes` vezes.
function dilate(px, S, passes) {
  for (let p = 0; p < passes; p++) {
    const src = px.slice();
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const i = (y * S + x) * 4;
        if (src[i + 3]) continue;
        let n = 0;
        const sum = [0, 0, 0];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= S || yy >= S) continue;
          const j = (yy * S + xx) * 4;
          if (!src[j + 3]) continue;
          sum[0] += src[j];
          sum[1] += src[j + 1];
          sum[2] += src[j + 2];
          n++;
        }
        if (n) px.set([sum[0] / n, sum[1] / n, sum[2] / n, 255], i);
      }
    }
  }
}
