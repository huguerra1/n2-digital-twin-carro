// Modo 360°: fotos de uma volta completa do carro → IA acha o carro em cada foto → OpenCV recorta → o worker calibra
// a câmera e ajusta um molde de carro às silhuetas (ou esculpe o volume) → a cena mostra o gêmeo pintado com as fotos.
import * as THREE from 'three';
import { detectCar } from './vision/model.js';
import { loadDeepLab, vehiclePrior } from './vision/segment-model.js';

const GRID = { cols: 6, rows: 4 };
const FEATHER = 3; // px: o alfa da máscara no atlas sobe de 0 a 1 nesta faixa a partir da borda

// Distância (chanfro 3-4, em px) de cada pixel de carro até o fundo mais próximo; 0 fora da máscara.
function insideDistance(mask, W, H) {
  const d = new Float32Array(W * H);
  const big = 1e6;
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? big : 0;
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : d[y * W + x]);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (d[i]) d[i] = Math.min(d[i], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
    }
  }
  for (let y = H - 1; y >= 0; y--) {
    for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x;
      if (d[i]) d[i] = Math.min(d[i], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
    }
  }
  for (let i = 0; i < d.length; i++) d[i] /= 3;
  return d;
}
const base = import.meta.env.BASE_URL;

function createWorker() {
  const worker = new Worker(new URL('./vision/hull.worker.js', import.meta.url), { type: 'module' });
  let next = 0;
  const pending = new Map();
  const listeners = {};
  worker.onmessage = ({ data }) => {
    if (data.event) return listeners[data.event]?.(data);
    const p = pending.get(data.id);
    pending.delete(data.id);
    if (data.ok) p.resolve(data.result);
    else p.reject(new Error(data.error));
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || 'falha no worker'));
    pending.clear();
  };
  return {
    call(type, payload, transfer = []) {
      const id = next++;
      worker.postMessage({ id, type, payload }, transfer);
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    on(event, fn) {
      listeners[event] = fn;
    },
  };
}

const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));
const grow = ([x, y, w, h], f) => [x - w * f, y - h * f, w * (1 + 2 * f), h * (1 + 2 * f)];
const SEG_KEYS = ['blur', 'blurSize', 'sigmaColor', 'bboxMargin', 'gcIterations', 'gcMaxWidth', 'morphSize', 'convexTop'];
const BUILD_KEYS = ['model360', 'tolerance', 'resolution', 'smoothing', 'calibIterations', 'maxTriangles', 'refine360', 'refineCore', 'refineBand'];

export class Mode360 {
  constructor({ view, twin, params, overlay, maskCanvas, onStatus }) {
    Object.assign(this, { view, twin, params, overlay, maskCanvas, onStatus });
    this.worker = null;
    this.meta = null;
    this.views = [];
    this.result = null;
    this.busy = false;
    this.current = 0;
    this.frameTime = 0;
    this.liveDetecting = false;
    this.stats = {};
    this.work = document.createElement('canvas');
    this.atlas = document.createElement('canvas');
    this.photoTexture = null;
    this.photoPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ depthWrite: false, toneMapped: false, fog: false }));
    this.photoPlane.visible = false;
    this.photoPlane.renderOrder = -1;
    view.scene.add(this.photoPlane);
    this.saved = null;
  }

  get ready() {
    return !!this.result && !this.busy;
  }

  async listCars() {
    const res = await fetch(`${base}assets/360/index.json`);
    return res.json();
  }

  async #ensureWorker() {
    if (this.worker) return;
    this.worker = createWorker();
    this.worker.on('progress', ({ done, total, score }) => {
      this.onStatus(`Calibrando a câmera: ${done}/${total} tentativas, ${(score * 100).toFixed(1)}% das silhuetas coerentes…`);
    });
    this.worker.on('mesh', (mesh) => {
      this.twin.setGeometry(mesh);
      this.onStatus(`Esculpindo: ${mesh.step}/${mesh.total} vistas aplicadas, ${mesh.triangles.toLocaleString('pt-BR')} triângulos…`);
    });
    this.round = '';
    this.worker.on('stage', ({ stage, round, rounds, text }) => {
      this.round = rounds ? ` (volta ${round}/${rounds})` : '';
      if (stage !== 'molde') this.onStatus(`${text[0].toUpperCase()}${text.slice(1)}${this.round}…`);
    });
    this.worker.on('fit', (mesh) => {
      this.twin.setGeometry(mesh);
      this.onStatus(`Ajustando o molde às silhuetas${this.round}: etapa ${mesh.stage}/3, ${mesh.evals} tentativas, ${(mesh.loss * 100).toFixed(1)}% de diferença…`);
    });
    this.onStatus('Carregando o OpenCV no worker…');
    await this.worker.call('init');
  }

  async #load(id) {
    const meta = await (await fetch(`${base}assets/360/${id}/vistas.json`)).json();
    const images = await Promise.all(
      meta.vistas.map(async (v) => {
        const img = new Image();
        img.src = `${base}assets/360/${id}/${v.arquivo}`;
        await img.decode();
        return img;
      }),
    );
    const W = meta.largura;
    const H = meta.altura;
    this.atlas.width = GRID.cols * W;
    this.atlas.height = GRID.rows * H;
    const ctx = this.atlas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, this.atlas.width, this.atlas.height);
    this.views = meta.vistas.map((v, i) => {
      ctx.drawImage(images[i], (i % GRID.cols) * W, Math.floor(i / GRID.cols) * H);
      return { angle: v.angulo, datasetBox: v.caixa, image: images[i], det: null, bbox: null, polygon: [], mask: null };
    });
    this.meta = { ...meta, id };
    this.result = null;
    await this.worker.call('reset');
  }

  // Passa por todas as fotos: COCO-SSD (TF.js) acha o carro, o worker recorta com OpenCV; depois calibra e esculpe.
  async build() {
    if (this.busy) return;
    this.busy = true;
    const t0 = performance.now();
    try {
      await this.#ensureWorker();
      if (this.meta?.id !== this.params.car360) {
        this.onStatus('Carregando as fotos…');
        await this.#load(this.params.car360);
      }
      const { largura: W, altura: H } = this.meta;
      this.work.width = W;
      this.work.height = H;
      const ctx = this.work.getContext('2d', { willReadFrequently: true });
      const stats = { tf: 0, gc: 0, detected: 0 };
      this.twin.uniforms.uCount.value = 0; // até calibrar, a malha parcial usa a cor da pintura
      for (const [i, v] of this.views.entries()) {
        ctx.drawImage(v.image, 0, 0);
        let t = performance.now();
        v.det = await detectCar(this.work, this.params.minScore);
        stats.tf += performance.now() - t;
        if (v.det) stats.detected++;
        // Caixa 4% maior: o GrabCut trata o lado de fora como fundo, e um retrovisor cortado some do 3D inteiro.
        v.referenceBox = this.params.datasetBoxes ? v.datasetBox : (v.det?.bbox ?? v.datasetBox);
        v.bbox = grow(v.referenceBox, 0.04);
        const imageData = ctx.getImageData(0, 0, W, H);
        let prior;
        if (this.params.segPrior === 'deeplab') {
          await loadDeepLab();
          prior = vehiclePrior(this.work);
        }
        t = performance.now();
        // O 360° tem kernel próprio: com o do modo foto (9), a faixa fina de teto das fotos de frente e de trás some.
        const params = { ...pick(this.params, SEG_KEYS), morphSize: this.params.morph360 };
        const transfer = prior ? [imageData.data.buffer, prior.buffer] : [imageData.data.buffer];
        const r = await this.worker.call('mask', { index: i, imageData, bbox: v.bbox, params, prior }, transfer);
        if (!r.mask.some((pixel) => pixel !== 0)) throw new Error(`máscara vazia na vista ${i + 1}; ajuste a segmentação`);
        stats.gc += performance.now() - t;
        v.mask = r.mask;
        v.polygon = r.polygon;
        this.#maskIntoAtlas(i, r.mask);
        this.current = i;
        this.#drawView(i, v.det);
        this.onStatus(`Vista ${i + 1}/${this.views.length} (${v.angle.toFixed(0)}°): ${this.params.datasetBoxes ? 'caixa do dataset' : v.det ? `${v.det.label} ${(v.det.score * 100).toFixed(0)}%` : 'sem detecção, caixa do dataset'}`);
      }
      const { paint } = await this.worker.call('paint', { k: this.params.kClusters });
      this.twin.setPaint(paint ?? [128, 128, 128]);
      this.twin.group.visible = true;
      this.twin.group.rotation.y = 0;
      await this.#sculpt(true);
      if (this.result.masks) {
        // O GrabCut guiado pelo molde mudou as máscaras: a cor da lataria sai das máscaras novas.
        const { paint: refined } = await this.worker.call('paint', { k: this.params.kClusters });
        this.twin.setPaint(refined ?? paint ?? [128, 128, 128]);
      }
      this.stats = { ...stats, n: this.views.length, seconds: (performance.now() - t0) / 1000 };
      this.onStatus(`Gêmeo pronto em ${this.stats.seconds.toFixed(1)} s. Gire a cena com o mouse ou ligue "Comparar com a foto".`);
    } catch (err) {
      console.error(err);
      this.onStatus(`Erro no modo 360°: ${err.message ?? err}`);
    } finally {
      this.busy = false;
    }
  }

  // Refaz só o gêmeo 3D (molde ou escultura), sem recortar nem calibrar de novo.
  async remesh() {
    if (this.busy || !this.result) return;
    this.busy = true;
    try {
      await this.#sculpt(false);
      this.onStatus('Malha refeita com a mesma calibração.');
    } catch (err) {
      this.onStatus(`Erro ao refazer a malha: ${err.message ?? err}`);
    } finally {
      this.busy = false;
    }
  }

  async #sculpt(recalibrate) {
    const { largura: width, altura: height, focalPx, sentido: dir, comprimento: length } = this.meta;
    const result = await this.worker.call('build', {
      angles: this.views.map((v) => v.angle),
      // Caixa sem a margem do GrabCut: a base dela marca onde os pneus tocam o chão.
      boxes: this.views.map((v) => v.referenceBox),
      img: { width, height },
      focalPx,
      dir,
      length,
      params: pick(this.params, BUILD_KEYS),
      recalibrate,
    });
    this.twin.setGeometry(result);
    if (result.masks) {
      result.masks.forEach((mask, i) => {
        this.views[i].mask = mask;
        this.views[i].polygon = result.polygons[i];
        this.#maskIntoAtlas(i, mask);
      });
      this.#drawView(this.current, this.views[this.current].det);
    }
    this.twin.setPhotos(result.cameras, this.atlas, GRID, { width, height });
    this.result = result;
  }

  #maskIntoAtlas(i, mask) {
    const { largura: W, altura: H } = this.meta;
    const ctx = this.atlas.getContext('2d', { willReadFrequently: true });
    const x = (i % GRID.cols) * W;
    const y = Math.floor(i / GRID.cols) * H;
    // A foto original fica guardada em `image`: o alfa novo não pode multiplicar o anterior (o canvas é pré-multiplicado).
    const tmp = document.createElement('canvas');
    tmp.width = W;
    tmp.height = H;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(this.views[i].image, 0, 0);
    const cell = tctx.getImageData(0, 0, W, H);
    const dist = insideDistance(mask, W, H);
    for (let p = 0; p < mask.length; p++) cell.data[p * 4 + 3] = Math.round(255 * Math.min(1, dist[p] / FEATHER));
    ctx.putImageData(cell, x, y);
  }

  #drawView(i, det) {
    const v = this.views[i];
    const { largura: W, altura: H } = this.meta;
    if (this.overlay.width !== W || this.overlay.height !== H) {
      this.overlay.width = W;
      this.overlay.height = H;
    }
    const ctx = this.overlay.getContext('2d');
    ctx.drawImage(v.image, 0, 0);
    if (v.polygon.length) {
      ctx.fillStyle = 'rgba(57, 208, 216, 0.18)';
      ctx.strokeStyle = '#39d0d8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      v.polygon.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    const box = det?.bbox ?? v.bbox;
    if (box) {
      ctx.strokeStyle = '#f2cc60';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(...box);
      ctx.fillStyle = '#f2cc60';
      ctx.font = '12px system-ui';
      ctx.fillText(det ? `${det.label} ${(det.score * 100).toFixed(0)}%` : 'caixa do dataset', box[0] + 3, box[1] + 13);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(0, H - 18, 132, 18);
    ctx.fillStyle = '#e8eaf0';
    ctx.fillText(`vista ${i + 1}/${this.views.length} · ${v.angle.toFixed(0)}°`, 5, H - 5);
    if (v.mask) {
      if (this.maskCanvas.width !== W || this.maskCanvas.height !== H) {
        this.maskCanvas.width = W;
        this.maskCanvas.height = H;
      }
      const img = new ImageData(W, H);
      for (let p = 0; p < v.mask.length; p++) {
        img.data[p * 4] = img.data[p * 4 + 1] = img.data[p * 4 + 2] = v.mask[p];
        img.data[p * 4 + 3] = 255;
      }
      this.maskCanvas.getContext('2d').putImageData(img, 0, 0);
    }
  }

  showCurrent() {
    const view = this.views[this.current];
    if (this.ready && view) this.#drawView(this.current, view.liveDet ?? view.det);
  }

  // Chamado a cada quadro no modo 360°: reproduz a volta, roda a IA ao vivo na foto da vez e sincroniza o gêmeo.
  tick(now) {
    if (!this.ready) return;
    const p = this.params;
    if (p.play360 && now - this.frameTime > 1000 / p.photosPerSecond) {
      this.frameTime = now;
      this.current = (this.current + 1) % this.views.length;
      const i = this.current;
      this.#drawView(i, this.views[i].liveDet ?? this.views[i].det);
      if (!this.liveDetecting) {
        this.liveDetecting = true;
        const ctx = this.work.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(this.views[i].image, 0, 0);
        const t = performance.now();
        detectCar(this.work, p.minScore)
          .then((det) => {
            this.views[i].liveDet = det;
            this.stats.liveTf = performance.now() - t;
          })
          .finally(() => (this.liveDetecting = false));
      }
    }
    const cam = this.result.cameras[this.current];
    if (p.compare) {
      this.#placeCompareCamera(this.current);
      this.twin.syncAngle = 0;
    } else if (p.play360) {
      // Gira o gêmeo para a câmera da cena ver o carro do mesmo lado que a foto mostra.
      const { camera, controls } = this.view;
      const scene = Math.atan2(camera.position.z - controls.target.z, camera.position.x - controls.target.x);
      this.twin.syncAngle = Math.atan2(cam.center[2], cam.center[0]) - scene;
    } else {
      this.twin.syncAngle = null;
    }
  }

  // "Comparar com a foto": a câmera da cena vira a câmera calibrada e a foto fica atrás do gêmeo, no plano da imagem.
  setCompare(on) {
    const { camera, controls, ground, grid } = this.view;
    if (on && this.ready) {
      this.saved ??= { position: camera.position.clone(), target: controls.target.clone(), fov: camera.fov };
      controls.enabled = false;
      ground.visible = grid.visible = false;
      this.photoPlane.visible = true;
      this.twin.material.transparent = true;
      this.twin.material.needsUpdate = true; // `transparent` muda o programa (define OPAQUE)
      this.#placeCompareCamera(this.current);
    } else {
      if (this.saved) {
        camera.position.copy(this.saved.position);
        controls.target.copy(this.saved.target);
        camera.fov = this.saved.fov;
        this.saved = null;
      }
      camera.clearViewOffset();
      camera.updateProjectionMatrix();
      controls.enabled = true;
      ground.visible = grid.visible = true;
      this.view.resize();
      this.photoPlane.visible = false;
      this.twin.material.transparent = false;
      this.twin.material.needsUpdate = true;
      this.twin.material.opacity = 1;
      if (on) this.params.compare = false;
    }
  }

  #placeCompareCamera(i) {
    const { camera, renderer } = this.view;
    const { largura: W, altura: H, focalPx: F } = this.meta;
    const { cameras, target, cal } = this.result;
    camera.position.set(...cameras[i].center);
    camera.up.set(0, 1, 0);
    camera.lookAt(...target);
    camera.fov = (2 * Math.atan(H / 2 / F) * 180) / Math.PI;
    const size = renderer.getSize(new THREE.Vector2());
    const k = size.y / H;
    camera.setViewOffset(size.x, size.y, -cal.du * k, -cal.dv * k, size.x, size.y);
    camera.updateProjectionMatrix();
    // Plano da foto a 40 m, perpendicular ao eixo óptico, centrado no centro da imagem (que está a −du, −dv do eixo).
    const d = 40;
    const f = new THREE.Vector3();
    camera.getWorldDirection(f);
    const r = new THREE.Vector3().crossVectors(f, camera.up).normalize();
    const u = new THREE.Vector3().crossVectors(r, f);
    this.photoPlane.position.copy(camera.position).addScaledVector(f, d).addScaledVector(r, (-cal.du * d) / F).addScaledVector(u, (cal.dv * d) / F);
    this.photoPlane.quaternion.copy(camera.quaternion);
    this.photoPlane.scale.set((W * d) / F, (H * d) / F, 1);
    if (this.photoIndex !== i) {
      this.photoIndex = i;
      this.photoTexture?.dispose();
      this.photoTexture = new THREE.Texture(this.views[i].image);
      this.photoTexture.colorSpace = THREE.SRGBColorSpace;
      this.photoTexture.needsUpdate = true;
      this.photoPlane.material.map = this.photoTexture;
      this.photoPlane.material.needsUpdate = true;
    }
    this.twin.material.opacity = this.params.compareOpacity;
  }

  hudRows() {
    const r = this.result;
    const s = this.stats;
    const rows = [['Fonte', `360° · ${this.meta?.nome ?? '–'}`]];
    if (!r) return rows;
    rows.push(['Detecção', `${s.detected}/${s.n} fotos · ${(s.tf / s.n).toFixed(0)} ms/foto${s.liveTf ? ` · ao vivo ${s.liveTf.toFixed(0)} ms` : ''}`]);
    rows.push(['GrabCut', `${(s.gc / s.n).toFixed(0)} ms/foto (worker)`]);
    rows.push(['Calibração', `${(r.calScore * 100).toFixed(1)}% coerente · ${(r.ms.calibration / 1000).toFixed(1)} s`]);
    rows.push(['Câmera', `${r.cal.distance.toFixed(1)} m do eixo · ${r.cal.cameraHeight.toFixed(2)} m de altura`]);
    if (r.fit) rows.push(['Molde', `${(r.fit.iou * 100).toFixed(1)}% de sobreposição · ${r.fit.evals} tentativas · ${(r.ms.fit / 1000).toFixed(1)} s`]);
    else rows.push(['Escultura', `${r.voxels.toLocaleString('pt-BR')} voxels · ${r.triangles.toLocaleString('pt-BR')} triângulos`]);
    rows.push(['Medidas', `${r.dims.length.toFixed(2)} × ${r.dims.width.toFixed(2)} × ${r.dims.height.toFixed(2)} m`]);
    if (r.fit) rows.push(['Entre-eixos', `${r.dims.wheelbase.toFixed(2)} m · roda ⌀ ${r.dims.wheelDiameter.toFixed(2)} m`]);
    rows.push(['Tempo total', `${s.seconds?.toFixed(1) ?? '–'} s`]);
    return rows;
  }
}
