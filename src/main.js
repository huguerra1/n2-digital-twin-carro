// Pipeline: captura → IA (COCO-SSD acha o carro) → PDI (OpenCV extrai contorno, rodas e cor) → cena 3D (gêmeo digital).
import './style.css';
import { Capture } from './capture.js';
import { loadOpenCV, analyzeCar } from './vision/opencv.js';
import { groundWheels } from './vision/sideprofile.js';
import { loadModel, detectCar, tensorCount } from './vision/model.js';
import { loadDeepLab, vehiclePrior } from './vision/segment-model.js';
import { createScene } from './scene/scene.js';
import { CarTwin } from './scene/objects.js';
import { Twin360 } from './scene/twin360.js';
import { Mode360 } from './mode360.js';
import { params, createUI } from './ui.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import * as THREE from 'three';

const SAMPLES = {
  'Toyota Yaris (branco)': 'yaris-branco.jpg',
  'Ford Fiesta (azul)': 'fiesta-azul.jpg',
  'IZH 21251 (verde)': 'izh-verde.jpg',
};
const sampleUrl = (file) => `${import.meta.env.BASE_URL}assets/carros/${file}`;

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const work = document.createElement('canvas'); // quadro reduzido que a IA e o PDI analisam
const overlay = $('preview-overlay');
const out = { mask: $('preview-mask'), maskCrop: document.createElement('canvas'), edges: document.createElement('canvas') };
const photoCrop = document.createElement('canvas');

const capture = new Capture();
const view = createScene($('app'));
const twin = new CarTwin(view.scene);
const twin360 = new Twin360(view.scene);
const state = { mode: 'foto', cameraView: 'perspective', ready: false, busy: false, dirty: false, lastRun: 0, detection: null, plan: null, tfMs: 0, hudAt: 0 };

// Só em `npm run dev`: acesso pelo console do navegador para depurar (não entra no build).
if (import.meta.env.DEV) window.__gemeo = { view, twin, twin360, params, state, get mode360() { return mode360; } };

const mode360 = new Mode360({
  view,
  twin: twin360,
  params,
  overlay,
  maskCanvas: out.mask,
  onStatus: (text) => (statusEl.textContent = text),
});

const ui = createUI({
  samples: SAMPLES,
  rimLight: view.lights.rim,
  onSample: (file) => useSource(() => capture.loadImage(sampleUrl(file))),
  onOpenFile: () => $('file').click(),
  onWebcam: () => useSource(() => capture.startWebcam()),
  onMode: setMode,
  onView: (name) => {
    params.turntable = false;
    state.cameraView = name;
    if (state.mode === '360') {
      params.play360 = false;
      twin360.syncAngle = null;
      twin360.group.rotation.y = 0;
    } else {
      twin.group.rotation.y = 0;
    }
    const preset = name === 'front' && state.mode === 'foto' && twin.dims?.front === 'left' ? 'frontLeft' : name;
    view.setView(preset, (state.mode === '360' ? mode360.result?.dims.length : twin.dims?.length) ?? 4);
    syncUI();
  },
  onRotate: () => {
    params.play360 = false;
    params.turntable = !params.turntable;
    state.cameraView = 'free';
    syncUI();
  },
  onTurn: (direction) => {
    params.turntable = params.play360 = false;
    twin360.syncAngle = null;
    const current = state.mode === '360' ? twin360 : twin;
    current.group.rotation.y += (direction === 'left' ? -1 : 1) * Math.PI / 12;
    state.cameraView = 'free';
    syncUI();
  },
  onPlayPhotos: () => {
    params.turntable = false;
    params.play360 = !params.play360;
    state.cameraView = 'free';
    syncUI();
  },
  onAnalyze: () => (state.dirty = true),
  onRebuild: () => state.plan && rebuild(),
  onTexture: () => applyTexture(),
  onExport: async () => {
    const { mode } = state;
    const current = mode === '360' ? twin360 : twin;
    if (mode === '360' ? !mode360.ready : !state.plan) {
      statusEl.textContent = 'Gere o modelo antes de exportar.';
      return;
    }
    try {
      const clone = current.group.clone(true);
      clone.rotation.set(0, 0, 0);
      clone.scale.set(1, 1, 1);
      const disposables = [];
      if (mode === '360') {
        // Molde: carroceria com a textura das fotos assada no mapa UV, retrovisores na cor da pintura e rodas de pneu.
        // Escultura (sem UV): cor sólida da pintura.
        const paint = new THREE.MeshStandardMaterial({ color: current.uniforms.uFallback.value.clone(), roughness: 0.4, metalness: 0.3 });
        const baked = current.bakeTexture(view.renderer);
        const mesh = clone.children[0];
        disposables.push(paint);
        if (baked) {
          const map = new THREE.CanvasTexture(baked);
          map.colorSpace = THREE.SRGBColorSpace;
          const body = new THREE.MeshStandardMaterial({ map, roughness: 0.5, metalness: 0.05 });
          const tire = new THREE.MeshStandardMaterial({ color: 0x1b1b1b, roughness: 0.9 });
          const geometry = mesh.geometry.clone();
          const { bodyTris, mirrorEnd } = geometry.userData;
          geometry.clearGroups();
          geometry.addGroup(0, bodyTris * 3, 0);
          geometry.addGroup(bodyTris * 3, (mirrorEnd - bodyTris) * 3, 1);
          geometry.addGroup(mirrorEnd * 3, geometry.getAttribute('position').count - mirrorEnd * 3, 2);
          for (const name of ['tire', 'glass']) geometry.deleteAttribute(name);
          mesh.geometry = geometry;
          mesh.material = [body, paint, tire];
          disposables.push(map, body, tire, geometry);
        } else {
          mesh.material = paint;
        }
      }
      const data = await new GLTFExporter().parseAsync(clone, { binary: true });
      for (const d of disposables) d.dispose();
      const url = URL.createObjectURL(new Blob([data], { type: 'model/gltf-binary' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `gemeo-${mode}.glb`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      statusEl.textContent = 'Modelo GLB exportado.';
    } catch (err) {
      statusEl.textContent = `Erro ao exportar: ${err.message ?? err}`;
    }
  },
  onBuild360: async () => {
    if (!state.ready || mode360.busy) return;
    setMode('360');
    if (params.compare) {
      params.compare = false;
      mode360.setCompare(false);
    }
    params.turntable = params.play360 = false;
    const result = mode360.build();
    syncUI();
    await result;
    updateHud();
    syncUI();
  },
  onRemesh360: async () => {
    if (state.mode !== '360' || !mode360.ready) return;
    if (params.compare) {
      params.compare = false;
      mode360.setCompare(false);
    }
    params.turntable = params.play360 = false;
    const result = mode360.remesh();
    syncUI();
    await result;
    updateHud();
    syncUI();
  },
  onCompare: (on) => {
    params.turntable = false;
    params.compare = on;
    mode360.setCompare(on);
    syncUI();
  },
});

view.controls.addEventListener('start', () => {
  state.cameraView = 'free';
  params.turntable = params.play360 = false;
  syncUI();
});

function syncUI() {
  const model = state.mode === '360' ? mode360.ready : Boolean(state.plan);
  ui.sync({ mode: state.mode, ready: state.ready, busy: mode360.busy, model, cameraView: state.cameraView });
}

function setMode(mode) {
  if (mode360.busy || state.mode === mode) return;
  if (params.compare) {
    params.compare = false;
    mode360.setCompare(false);
  }
  params.turntable = params.play360 = false;
  state.cameraView = 'free';
  state.mode = mode;
  twin.group.visible = mode === 'foto';
  twin360.group.visible = mode === '360';
  if (mode === '360') {
    if (mode360.ready) mode360.showCurrent();
    else {
      overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
      out.mask.getContext('2d').clearRect(0, 0, out.mask.width, out.mask.height);
    }
    statusEl.textContent = mode360.ready ? 'Modelo 360° pronto.' : 'Selecione uma sequência para reconstruir.';
  } else {
    state.dirty = true;
    statusEl.textContent = 'Modo foto selecionado.';
  }
  updateHud(state.plan);
  syncUI();
}
$('file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (file) useSource(() => capture.loadFile(file));
  e.target.value = '';
});

async function useSource(load) {
  setMode('foto');
  try {
    statusEl.textContent = 'Carregando fonte…';
    await load();
    state.dirty = true;
    state.lastRun = 0;
    statusEl.textContent = capture.live ? 'Ao vivo: análise contínua.' : 'Foto carregada.';
  } catch (err) {
    statusEl.textContent = `Não deu para abrir a fonte: ${err.message}`;
  }
}

async function analyze() {
  state.busy = true;
  state.dirty = false;
  state.lastRun = performance.now();
  try {
    const scale = capture.drawTo(work, params.workWidth);
    const t0 = performance.now();
    state.detection = await detectCar(work, params.minScore);
    if (state.mode !== 'foto') return;
    state.tfMs = performance.now() - t0;
    // Sem detecção, usa quase o quadro inteiro como palpite inicial do GrabCut.
    const bbox = state.detection?.bbox ?? [work.width * 0.05, work.height * 0.05, work.width * 0.9, work.height * 0.9];
    let prior;
    if (params.segPrior === 'deeplab') {
      statusEl.textContent = 'Segmentando com o DeepLab…';
      await loadDeepLab();
      prior = vehiclePrior(work);
    }
    const plan = analyzeCar(work, bbox, params, out, prior);
    if (prior && !capture.live) statusEl.textContent = 'Foto analisada (GrabCut iniciado pelo DeepLab).';
    if (plan) plan.wheels = groundWheels(plan.polygon, plan.rect, plan.wheels);
    if (plan) {
      state.plan = { ...plan, scale, bbox };
      rebuild();
    }
    if (!capture.live) drawOverlay();
    updateHud(plan);
    syncUI();
  } catch (err) {
    console.error(err);
    statusEl.textContent = `Erro na análise: ${err.message ?? err}`;
  } finally {
    state.busy = false;
  }
}

// Monta o gêmeo com o resultado do PDI. A foto lateral é recortada na resolução original quando a fonte é foto.
function rebuild() {
  const { rect, wheels, palette, scale } = state.plan;
  const img = capture.live ? work : capture.source;
  const k = capture.live ? 1 : 1 / scale;
  photoCrop.width = Math.max(1, Math.round(rect.width * k));
  photoCrop.height = Math.max(1, Math.round(rect.height * k));
  const crop = photoCrop.getContext('2d');
  crop.drawImage(img, rect.x * k, rect.y * k, rect.width * k, rect.height * k, 0, 0, photoCrop.width, photoCrop.height);
  // Recorte pela máscara: onde a malha passa um pouco do carro, aparece a cor da pintura, não o fundo da foto.
  const alpha = document.createElement('canvas');
  alpha.width = out.maskCrop.width;
  alpha.height = out.maskCrop.height;
  const actx = alpha.getContext('2d');
  actx.drawImage(out.maskCrop, 0, 0);
  const m = actx.getImageData(0, 0, alpha.width, alpha.height);
  for (let i = 0; i < m.data.length; i += 4) m.data[i + 3] = m.data[i];
  actx.putImageData(m, 0, 0);
  crop.globalCompositeOperation = 'destination-in';
  crop.drawImage(alpha, 0, 0, photoCrop.width, photoCrop.height);
  crop.globalCompositeOperation = 'destination-over';
  crop.fillStyle = `rgb(${(palette[0]?.rgb ?? [128, 128, 128]).join(',')})`;
  crop.fillRect(0, 0, photoCrop.width, photoCrop.height);
  crop.globalCompositeOperation = 'source-over';
  const wheelImages = wheels.map((w) => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    c.getContext('2d').drawImage(img, (w.x - w.r) * k, (w.y - w.r) * k, 2 * w.r * k, 2 * w.r * k, 0, 0, 128, 128);
    return c;
  });
  twin.build(state.plan, wheelImages, params);
  twin.setPaint(palette[0]?.rgb ?? [128, 128, 128]);
  applyTexture();
}

function applyTexture() {
  if (!state.plan) return;
  const images = { foto: photoCrop, blueprint: out.edges, mascara: out.maskCrop };
  twin.setSideImage(images[params.textura]);
}

function drawOverlay() {
  const scale = Math.min(1, params.workWidth / capture.width);
  const w = Math.round(capture.width * scale);
  const h = Math.round(capture.height * scale);
  if (overlay.width !== w || overlay.height !== h) {
    overlay.width = w;
    overlay.height = h;
  }
  const ctx = overlay.getContext('2d');
  ctx.drawImage(capture.source, 0, 0, w, h);
  const plan = state.plan;
  if (plan) {
    const f = w / Math.round(capture.width * plan.scale); // anotações foram feitas na escala da análise
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#f2cc60';
    ctx.strokeRect(...plan.bbox.map((v) => v * f));
    ctx.fillStyle = '#f2cc60';
    ctx.font = '14px system-ui';
    const label = state.detection ? `${state.detection.label} ${(state.detection.score * 100).toFixed(0)}%` : 'sem detecção';
    ctx.fillText(label, plan.bbox[0] * f + 4, plan.bbox[1] * f + 16);
    ctx.strokeStyle = '#39d0d8';
    ctx.beginPath();
    plan.polygon.forEach(([x, y], i) => (i ? ctx.lineTo(x * f, y * f) : ctx.moveTo(x * f, y * f)));
    ctx.closePath();
    ctx.stroke();
    ctx.strokeStyle = '#ff7bd5';
    for (const wh of plan.wheels) {
      ctx.setLineDash(wh.source === 'Hough' ? [] : [5, 4]);
      ctx.beginPath();
      ctx.arc(wh.x * f, wh.y * f, wh.r * f, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillStyle = '#39d0d8';
    ctx.fillRect(plan.centroid.x * f - 3, plan.centroid.y * f - 3, 6, 6);
  }
}

function renderRows(rows) {
  const primary = new Set(['Fonte', 'Detecção', 'Medidas estimadas', 'Medidas', 'Entre-eixos', 'Molde', 'Escultura']);
  $('info').replaceChildren();
  $('diagnostic-info').replaceChildren();
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = value;
    row.append(term, detail);
    $(primary.has(label) ? 'info' : 'diagnostic-info').append(row);
  }
}

function updateHud(plan) {
  if (state.mode === '360') {
    renderRows(mode360.hudRows());
    $('palette').innerHTML = '';
    return;
  }
  const d = twin.dims;
  const det = state.detection;
  const rows = [
    ['Fonte', { image: 'foto', video: 'vídeo', webcam: 'webcam' }[capture.kind]],
    ['Detecção', det ? `${det.label} · ${(det.score * 100).toFixed(0)}%` : 'nenhum veículo (quadro inteiro)'],
    ['IA / PDI', `${state.tfMs.toFixed(0)} ms / ${plan ? plan.ms.toFixed(0) : '–'} ms`],
    ['Tensores TF', tensorCount()],
    ['Contorno', plan ? `${plan.polygon.length} vértices` : 'não encontrado'],
    ['Rodas', plan ? plan.wheels.map((w) => w.source).join(' + ') : '–'],
  ];
  if (d) {
    rows.push(['Medidas estimadas', `${d.length.toFixed(2)} × ${d.width.toFixed(2)} × ${d.height.toFixed(2)} m`]);
    rows.push(['Frente', d.front === 'left' ? 'à esquerda na foto' : 'à direita na foto']);
    rows.push(['Entre-eixos', `${d.wheelbase.toFixed(2)} m · roda ⌀ ${d.wheelDiameter.toFixed(2)} m`]);
  }
  renderRows(rows);
  $('palette').innerHTML = (state.plan?.palette ?? [])
    .map(({ rgb, share }) => `<span title="${(share * 100).toFixed(0)}%" style="flex:${share};background:rgb(${rgb})"></span>`)
    .join('');
}

let last = performance.now();
let fpsStart = last;
let frames = 0;
view.renderer.setAnimationLoop((now) => {
  frames += 1;
  if (now - fpsStart >= 1000) {
    $('stats').textContent = `${Math.round(frames * 1000 / (now - fpsStart))} FPS`;
    fpsStart = now;
    frames = 0;
  }
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (state.mode === '360') {
    mode360.tick(now);
    twin360.update(dt, params, view.renderer);
    if (now - state.hudAt > 500) {
      state.hudAt = now;
      updateHud();
    }
  } else if (state.ready && capture.ready) {
    if (capture.live) {
      // Vídeo/webcam: renderiza todo quadro, analisa a cada intervalo (a IA é a parte mais pesada).
      if (!state.busy && now - state.lastRun > params.analysisIntervalMs) analyze();
      drawOverlay();
    } else if (state.dirty && !state.busy) {
      analyze();
    }
  }
  if (state.mode === 'foto') twin.update(dt, params);
  if (view.controls.enabled) view.controls.update();
  view.renderer.render(view.scene, view.camera);
});

async function init() {
  try {
    statusEl.textContent = 'Preparando a análise de imagens…';
    await Promise.all([loadOpenCV(), loadModel(), capture.loadImage(sampleUrl(params.amostra))]);
    state.ready = true;
    state.dirty = true;
    statusEl.textContent = 'Pronto para inspecionar.';
    syncUI();
    mode360.listCars().then((list) => {
      ui.setCars(list);
      syncUI();
    }).catch((err) => console.warn('sem fotos 360°', err));
  } catch (err) {
    console.error(err);
    statusEl.textContent = `Falha ao iniciar: ${err.message ?? err}`;
  }
}
syncUI();
init();
