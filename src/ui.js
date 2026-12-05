// Painel lil-gui com todos os parâmetros e stats.js com o FPS.
import GUI from 'lil-gui';
import Stats from 'stats.js';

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
  turntable: true,
  turntableSpeed: 0.25,
  wheelSpeed: 3,
  wireframe: false,
  rimColor: '#58a6ff',
  // 360°: várias fotos em volta do carro
  car360: 'seq06',
  model360: 'molde',
  morph360: 3,
  convexTop: 0.55,
  tolerance: 2,
  resolution: 112,
  smoothing: 2,
  calibIterations: 140,
  maxTriangles: 400000,
  texture360: 'cor',
  sharpness: 6,
  selfLight: 0.35,
  play360: true,
  photosPerSecond: 6,
  compare: false,
  compareOpacity: 0.6,
  datasetBoxes: true,
};

export function createUI({ samples, onSample, onOpenFile, onWebcam, onAnalyze, onRebuild, onTexture, rimLight, onBuild360, onRemesh360, onCompare, onExport }) {
  const gui = new GUI({ title: 'Gêmeo digital · parâmetros' });

  const fonte = gui.addFolder('Fonte');
  fonte.add(params, 'amostra', samples).name('Foto de exemplo').onChange(onSample);
  fonte.add({ abrir: onOpenFile }, 'abrir').name('Abrir foto ou vídeo…');
  fonte.add({ webcam: onWebcam }, 'webcam').name('Usar webcam');

  const ia = gui.addFolder('IA · TensorFlow.js (COCO-SSD)');
  ia.add(params, 'minScore', 0.1, 0.9, 0.05).name('Confiança mínima').onFinishChange(onAnalyze);
  ia.add(params, 'analysisIntervalMs', 100, 2000, 50).name('Intervalo ao vivo (ms)');

  const pdi = gui.addFolder('PDI · OpenCV.js');
  pdi.add(params, 'workWidth', 240, 960, 16).name('Largura de trabalho (px)').onFinishChange(onAnalyze);
  pdi.add(params, 'blur', ['bilateral', 'gaussiano', 'mediana']).name('Suavização').onChange(onAnalyze);
  pdi.add(params, 'blurSize', 3, 15, 2).name('Tamanho do filtro').onFinishChange(onAnalyze);
  pdi.add(params, 'sigmaColor', 10, 150, 5).name('Sigma cor (bilateral)').onFinishChange(onAnalyze);
  pdi.add(params, 'bboxMargin', 0, 0.3, 0.01).name('Margem da caixa').onFinishChange(onAnalyze);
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
  cg.add(params, 'turntable').name('Girar plataforma');
  cg.add(params, 'turntableSpeed', -1, 1, 0.05).name('Velocidade do giro');
  cg.add(params, 'wheelSpeed', -10, 10, 0.5).name('Velocidade das rodas');
  cg.add(params, 'wireframe').name('Wireframe');
  cg.addColor(params, 'rimColor').name('Luz de recorte').onChange((v) => rimLight.color.set(v));
  cg.add({ exportar: onExport }, 'exportar').name('Baixar modelo GLB');

  const m360 = gui.addFolder('360° · fotos em volta do carro');
  const car360 = m360.add(params, 'car360', { 'Tata Nano (amarelo)': 'seq06' }).name('Carro (fotos EPFL)');
  m360.add(params, 'model360', { 'Molde ajustado às fotos': 'molde', 'Escultura por silhuetas': 'escultura' }).name('Gêmeo 3D');
  m360.add({ gerar: onBuild360 }, 'gerar').name('▶ Gerar gêmeo 360°');
  m360.add(params, 'datasetBoxes').name('Usar caixas anotadas');
  m360.add(params, 'morph360', 1, 15, 2).name('Kernel morfologia (360°)');
  m360.add(params, 'convexTop', 0, 0.9, 0.05).name('Envoltória no topo (fração)');
  m360.add(params, 'tolerance', 0, 5, 1).name('Vistas que podem discordar');
  m360.add(params, 'resolution', 64, 160, 8).name('Resolução da grade');
  m360.add(params, 'smoothing', 0, 4, 1).name('Suavização (passadas)');
  m360.add({ refazer: onRemesh360 }, 'refazer').name('↻ Refazer malha (mesma calibração)');
  m360.add(params, 'texture360', { 'Pintura sólida': 'cor', 'Fotos projetadas': 'fotos' }).name('Textura');
  m360.add(params, 'sharpness', 1, 24, 1).name('Nitidez da textura');
  m360.add(params, 'selfLight', 0, 1, 0.05).name('Luz própria da foto');
  m360.add(params, 'play360').name('Reproduzir a volta');
  m360.add(params, 'photosPerSecond', 1, 24, 1).name('Fotos por segundo');
  m360.add(params, 'compare').name('Comparar com a foto').onChange(onCompare);
  m360.add(params, 'compareOpacity', 0, 1, 0.05).name('Opacidade do gêmeo');

  const stats = new Stats();
  stats.showPanel(0);
  document.body.appendChild(stats.dom);
  const setCars = (list) => {
    car360.options(Object.fromEntries(list.map(({ id, nome }) => [nome, id])));
    car360.setValue(params.car360);
  };
  return { gui, stats, setCars };
}
