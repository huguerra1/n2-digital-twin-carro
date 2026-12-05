// Pipeline: captura → IA (COCO-SSD acha o carro) → PDI (OpenCV extrai contorno, rodas e cor) → cena 3D (gêmeo digital).
import './style.css';
import { Capture } from './capture.js';
import { loadOpenCV, analyzeCar } from './vision/opencv.js';
import { loadModel, detectCar, tensorCount } from './vision/model.js';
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
const overlay = $('preview-overlay'); // quadro + anotações; também é a textura do painel 3D
const out = { mask: $('preview-mask'), maskCrop: document.createElement('canvas'), edges: document.createElement('canvas') };
const photoCrop = document.createElement('canvas');

const capture = new Capture();
const view = createScene($('app'));
const twin = new CarTwin(view.scene);
const twin360 = new Twin360(view.scene);
// mode: 'foto' (uma foto, vídeo ou webcam → carroceria extrudada) ou '360' (várias fotos → escultura por silhuetas).
const state = { mode: 'foto', ready: false, busy: false, dirty: false, lastRun: 0, detection: null, plan: null, tfMs: 0, hudAt: 0 };
let panelTexture = null;
let panelSize = '';

const mode360 = new Mode360({
  view,
  twin: twin360,
  params,
  overlay,
  maskCanvas: out.mask,
  onStatus: (text) => (statusEl.textContent = text),
  onPanel: refreshPanel,
});

const ui = createUI({
  samples: SAMPLES,
  rimLight: view.lights.rim,
  onSample: (file) => useSource(() => capture.loadImage(sampleUrl(file))),
  onOpenFile: () => $('file').click(),
  onWebcam: () => useSource(() => capture.startWebcam()),
  onAnalyze: () => (state.dirty = true),
  onRebuild: () => state.plan && rebuild(),
  onTexture: () => applyTexture(),
  onExport: async () => {
    const current = state.mode === '360' ? twin360 : twin;
    if (state.mode === '360' ? !mode360.ready : !state.plan) {
      statusEl.textContent = 'Gere o modelo antes de exportar.';
      return;
    }
    try {
      const clone = current.group.clone(true);
      clone.rotation.set(0, 0, 0);
      clone.scale.set(1, 1, 1);
      let material;
      if (state.mode === '360') {
        material = new THREE.MeshStandardMaterial({ color: current.uniforms.uFallback.value.clone(), roughness: 0.4, metalness: 0.3 });
        clone.children[0].material = material;
      }
      const data = await new GLTFExporter().parseAsync(clone, { binary: true });
      material?.dispose();
      const url = URL.createObjectURL(new Blob([data], { type: 'model/gltf-binary' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `gemeo-${state.mode}.glb`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      statusEl.textContent = 'Modelo GLB exportado.';
    } catch (err) {
      statusEl.textContent = `Erro ao exportar: ${err.message ?? err}`;
    }
  },
  onBuild360: () => {
    if (!state.ready) return;
    setMode('360');
    mode360.build().then(updateHud);
  },
  onRemesh360: () => mode360.remesh().then(updateHud),
  onCompare: (on) => {
    mode360.setCompare(on);
    ui.gui.controllersRecursive().forEach((c) => c.updateDisplay()); // desmarca se não havia gêmeo pronto
  },
});

function setMode(mode) {
  if (state.mode === '360' && mode !== '360' && params.compare) {
    params.compare = false;
    mode360.setCompare(false);
    ui.gui.controllersRecursive().forEach((c) => c.updateDisplay());
  }
  state.mode = mode;
  twin.group.visible = mode === 'foto';
  twin360.group.visible = mode === '360';
}

// O painel 3D usa o mesmo canvas da prévia; se o tamanho mudar, a textura precisa ser recriada.
function refreshPanel() {
  const size = `${overlay.width}x${overlay.height}`;
  if (!panelTexture || size !== panelSize) {
    panelTexture = view.setPanelCanvas(overlay);
    panelSize = size;
  }
  panelTexture.needsUpdate = true;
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
    state.tfMs = performance.now() - t0;
    // Sem detecção, usa quase o quadro inteiro como palpite inicial do GrabCut.
    const bbox = state.detection?.bbox ?? [work.width * 0.05, work.height * 0.05, work.width * 0.9, work.height * 0.9];
    const plan = analyzeCar(work, bbox, params, out);
    if (plan) {
      state.plan = { ...plan, scale, bbox };
      rebuild();
    }
    if (!capture.live) drawOverlay();
    updateHud(plan);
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
  photoCrop.getContext('2d').drawImage(img, rect.x * k, rect.y * k, rect.width * k, rect.height * k, 0, 0, photoCrop.width, photoCrop.height);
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
  refreshPanel();
}

function updateHud(plan) {
  if (state.mode === '360') {
    $('info').innerHTML = mode360.hudRows().map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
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
    rows.push(['Entre-eixos', `${d.wheelbase.toFixed(2)} m · roda ⌀ ${d.wheelDiameter.toFixed(2)} m`]);
  }
  $('info').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  $('palette').innerHTML = (state.plan?.palette ?? [])
    .map(({ rgb, share }) => `<span title="${(share * 100).toFixed(0)}%" style="flex:${share};background:rgb(${rgb})"></span>`)
    .join('');
}

let last = performance.now();
view.renderer.setAnimationLoop((now) => {
  ui.stats.begin();
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (state.mode === '360') {
    mode360.tick(now);
    twin360.update(dt, params);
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
  ui.stats.end();
});

async function init() {
  try {
    statusEl.textContent = 'Carregando OpenCV.js (~13 MB) e COCO-SSD…';
    await Promise.all([loadOpenCV(), loadModel(), capture.loadImage(sampleUrl(params.amostra))]);
    state.ready = true;
    state.dirty = true;
    statusEl.textContent = 'Pronto. Troque a foto, abra um vídeo, use a webcam ou gere o gêmeo 360°.';
    mode360.listCars().then(ui.setCars).catch((err) => console.warn('sem fotos 360°', err));
  } catch (err) {
    console.error(err);
    statusEl.textContent = `Falha ao iniciar: ${err.message ?? err}`;
  }
}
init();
