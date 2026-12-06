// Controles de inspeção e ajustes avançados de reconstrução.
import GUI from 'lil-gui';

export const params = {
  amostra: 'yaris-branco.jpg',
  // IA
  minScore: 0.4,
  analysisIntervalMs: 400,
  // PDI
  workWidth: 480,
  blur: 'bilateral',
  blurSize: 7,
  sigmaColor: 60,
  bboxMargin: 0.08,
  segPrior: 'nenhum', // 'deeplab': máscara inicial do GrabCut pela segmentação semântica (TF.js)
  gcIterations: 3,
  gcMaxWidth: 240,
  morphSize: 9,
  approxEps: 0.003,
  cannyLow: 50,
  cannyHigh: 140,
  houghAccum: 28,
  kClusters: 4,
  // 3D
  textura: 'foto',
  length: 4.0,
  widthRatio: 0.42,
  turntable: false,
  turntableSpeed: 0.50,
  wheelSpeed: 0,
  wireframe: false,
  rimColor: '#58a6ff',
  // 360°: várias fotos em volta do carro
  car360: 'seq06',
  model360: 'molde',
  morph360: 3,
  convexTop: 0.55,
  refine360: 2, // voltas de GrabCut guiado pelo molde (0 desliga)
  refineCore: 0.06, // erosão da silhueta do molde que vira "carro certo", fração do tamanho do carro na foto
  refineBand: 0.05, // faixa em volta da silhueta onde o GrabCut ainda decide, fração do tamanho do carro
  tolerance: 2,
  resolution: 112,
  smoothing: 2,
  calibIterations: 140,
  maxTriangles: 400000,
  texture360: 'fotos',
  sharpness: 6,
  selfLight: 0.35,
  play360: false,
  photosPerSecond: 6,
  compare: false,
  compareOpacity: 0.6,
  datasetBoxes: true,
};

export function createUI({ samples, onSample, onOpenFile, onWebcam, onAnalyze, onRebuild, onTexture, rimLight, onBuild360, onRemesh360, onCompare, onExport, onMode, onView, onRotate, onTurn, onPlayPhotos }) {
  const byId = (id) => document.getElementById(id);
  const photo = byId('mode-photo');
  const orbit = byId('mode-orbit');
  const sample = byId('sample-select');
  const sequence = byId('sequence-select');
  const generate = byId('generate-360');
  const exportButton = byId('export-glb');
  const rotate = byId('rotate-model');
  const compare = byId('compare-model');
  const viewSelect = byId('view-select');
  const turns = document.querySelectorAll('[data-turn]');
  const play = byId('play-photos');

  sample.replaceChildren(...Object.entries(samples).map(([label, value]) => new Option(label, value)));
  sample.value = params.amostra;
  sample.addEventListener('change', () => {
    params.amostra = sample.value;
    onSample(sample.value);
  });
  sequence.addEventListener('change', () => (params.car360 = sequence.value));
  photo.addEventListener('click', () => onMode('foto'));
  orbit.addEventListener('click', () => onMode('360'));
  byId('open-file').addEventListener('click', onOpenFile);
  byId('open-webcam').addEventListener('click', onWebcam);
  generate.addEventListener('click', onBuild360);
  exportButton.addEventListener('click', onExport);
  rotate.addEventListener('click', onRotate);
  compare.addEventListener('click', () => onCompare(!params.compare));
  play.addEventListener('click', onPlayPhotos);
  for (const button of turns) button.addEventListener('click', () => onTurn(button.dataset.turn));
  viewSelect.addEventListener('change', () => onView(viewSelect.value));

  const gui = new GUI({ container: byId('advanced-controls'), title: 'Parâmetros de reconstrução' });

  const ia = gui.addFolder('IA · TensorFlow.js (COCO-SSD)');
  ia.add(params, 'minScore', 0.1, 0.9, 0.05).name('Confiança mínima').onFinishChange(onAnalyze);
  ia.add(params, 'analysisIntervalMs', 100, 2000, 50).name('Intervalo ao vivo (ms)');

  const pdi = gui.addFolder('PDI · OpenCV.js');
  pdi.add(params, 'workWidth', 240, 960, 16).name('Largura de trabalho (px)').onFinishChange(onAnalyze);
  pdi.add(params, 'blur', ['bilateral', 'gaussiano', 'mediana']).name('Suavização').onChange(onAnalyze);
  pdi.add(params, 'blurSize', 3, 15, 2).name('Tamanho do filtro').onFinishChange(onAnalyze);
  pdi.add(params, 'sigmaColor', 10, 150, 5).name('Sigma cor (bilateral)').onFinishChange(onAnalyze);
  pdi.add(params, 'bboxMargin', 0, 0.3, 0.01).name('Margem da caixa').onFinishChange(onAnalyze);
  pdi.add(params, 'segPrior', { 'Só a caixa (COCO-SSD)': 'nenhum', 'Caixa + DeepLab (TF.js)': 'deeplab' }).name('Início do GrabCut').onChange(onAnalyze);
  pdi.add(params, 'gcIterations', 1, 8, 1).name('Iterações GrabCut').onFinishChange(onAnalyze);
  pdi.add(params, 'gcMaxWidth', 120, 480, 20).name('Largura GrabCut (px)').onFinishChange(onAnalyze);
  pdi.add(params, 'morphSize', 1, 25, 2).name('Kernel morfologia').onFinishChange(onAnalyze);
  pdi.add(params, 'approxEps', 0.001, 0.02, 0.001).name('Simplificação contorno').onFinishChange(onAnalyze);
  pdi.add(params, 'cannyLow', 0, 255, 5).name('Canny limiar baixo').onFinishChange(onAnalyze);
  pdi.add(params, 'cannyHigh', 0, 255, 5).name('Canny limiar alto').onFinishChange(onAnalyze);
  pdi.add(params, 'houghAccum', 10, 80, 1).name('Hough acumulador').onFinishChange(onAnalyze);
  pdi.add(params, 'kClusters', 2, 8, 1).name('k (cores)').onFinishChange(onAnalyze);

  const cg = gui.addFolder('3D · Three.js');
  cg.add(params, 'textura', { 'Foto': 'foto', 'Blueprint (Canny)': 'blueprint', 'Máscara': 'mascara' }).name('Textura lateral').onChange(onTexture);
  cg.add(params, 'length', 2.5, 6, 0.1).name('Comprimento real (m)').onFinishChange(onRebuild);
  cg.add(params, 'widthRatio', 0.25, 0.6, 0.01).name('Largura / comprimento').onFinishChange(onRebuild);
  cg.add(params, 'turntableSpeed', -1, 1, 0.05).name('Velocidade do giro');
  cg.add(params, 'wheelSpeed', -10, 10, 0.5).name('Velocidade das rodas');
  cg.add(params, 'wireframe').name('Wireframe');
  cg.addColor(params, 'rimColor').name('Luz de recorte').onChange((v) => rimLight.color.set(v));

  const m360 = gui.addFolder('360° · fotos em volta do carro');
  m360.add(params, 'model360', { 'Molde ajustado às fotos': 'molde', 'Escultura por silhuetas': 'escultura' }).name('Gêmeo 3D');
  m360.add(params, 'datasetBoxes').name('Usar caixas anotadas');
  m360.add(params, 'morph360', 1, 15, 2).name('Kernel morfologia (360°)');
  m360.add(params, 'convexTop', 0, 0.9, 0.05).name('Envoltória no topo (fração)');
  m360.add(params, 'refine360', 0, 3, 1).name('Voltas de GrabCut guiado');
  m360.add(params, 'refineCore', 0.01, 0.2, 0.01).name('Miolo certo (fração)');
  m360.add(params, 'refineBand', 0.01, 0.2, 0.01).name('Faixa de decisão (fração)');
  m360.add(params, 'tolerance', 0, 5, 1).name('Vistas que podem discordar');
  m360.add(params, 'resolution', 64, 160, 8).name('Resolução da grade');
  m360.add(params, 'smoothing', 0, 4, 1).name('Suavização (passadas)');
  m360.add({ refazer: onRemesh360 }, 'refazer').name('↻ Refazer malha (mesma calibração)');
  m360.add(params, 'texture360', { 'Pintura sólida': 'cor', 'Fotos projetadas': 'fotos' }).name('Textura');
  m360.add(params, 'sharpness', 1, 24, 1).name('Nitidez da textura');
  m360.add(params, 'selfLight', 0, 1, 0.05).name('Luz própria da foto');
  m360.add(params, 'photosPerSecond', 1, 24, 1).name('Fotos por segundo');
  m360.add(params, 'compareOpacity', 0, 1, 0.05).name('Opacidade do gêmeo');

  for (const folder of [ia, pdi, cg, m360]) folder.close();
  const setCars = (list) => {
    sequence.replaceChildren(...list.map(({ id, nome }) => new Option(nome, id)));
    if (list.some(({ id }) => id === params.car360)) sequence.value = params.car360;
    params.car360 = sequence.value;
  };
  const sync = ({ mode, ready, busy, model, cameraView }) => {
    const isPhoto = mode === 'foto';
    photo.setAttribute('aria-pressed', String(isPhoto));
    orbit.setAttribute('aria-pressed', String(!isPhoto));
    photo.disabled = orbit.disabled = busy;
    byId('photo-controls').hidden = !isPhoto;
    byId('orbit-controls').hidden = isPhoto;
    sequence.disabled = generate.disabled = !ready || busy || !sequence.value;
    exportButton.disabled = !model || busy;
    compare.hidden = isPhoto;
    compare.disabled = !model || busy;
    compare.setAttribute('aria-pressed', String(params.compare));
    play.hidden = isPhoto;
    play.disabled = !model || busy;
    play.textContent = params.play360 ? 'Pausar fotos' : 'Reproduzir fotos';
    play.setAttribute('aria-pressed', String(params.play360));
    const locked = !model || busy || params.compare;
    rotate.disabled = viewSelect.disabled = locked;
    rotate.querySelector('span').textContent = params.turntable ? 'Pausar giro' : 'Girar modelo';
    rotate.setAttribute('aria-pressed', String(params.turntable));
    for (const button of turns) button.disabled = locked;
    viewSelect.value = cameraView;
    byId('stage-empty').hidden = isPhoto || model || busy;
  };
  return { setCars, sync };
}
