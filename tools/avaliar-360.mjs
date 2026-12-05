// Placar do modo 360°: roda no Node o mesmo pipeline do worker (GrabCut → calibração → molde) nas sequências do
// projeto e compara o gêmeo com as fotos e com as medidas de fábrica (`real` em vistas.json). Duas sobreposições:
// - IoU: silhueta do molde × máscara do GrabCut (o que o ajuste otimiza; máscara ruim puxa para baixo);
// - caixa: retângulo do molde projetado × caixa anotada à mão no dataset EPFL (não depende do GrabCut).
// Uso: npm run avaliar [-- seq06 seq02 ...] [--json caminho.json]
// Grava em docs/avaliacao/ uma folha por sequência: foto escurecida, borda da máscara (ciano) e do molde (magenta).
import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { params as defaults } from '../src/ui.js';
import { loadOpenCV, carMask } from '../src/vision/opencv.js';
import { viewMatrix, makeGrid, carve, calibrate, maskBox, SEARCH_BOX } from '../src/vision/hull.js';
import { initFromHull, fitCar, moldDims, rasterizer, shape } from '../src/vision/carmodel.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'public/assets/360');
const OUT = path.join(ROOT, 'docs/avaliacao');
const COLS = 6;

const args = process.argv.slice(2);
const jsonAt = args.indexOf('--json');
const jsonPath = jsonAt >= 0 ? args.splice(jsonAt, 2)[1] : null;
const ids = args.length ? args : JSON.parse(fs.readFileSync(path.join(DATA, 'index.json'), 'utf8')).map((c) => c.id);

const grow = ([x, y, w, h], f) => [x - w * f, y - h * f, w * (1 + 2 * f), h * (1 + 2 * f)];
const seg = { ...defaults, morphSize: defaults.morph360 };

// IoU de dois retângulos [x, y, w, h].
function boxIoU(a, b) {
  const w = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const h = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  return (w * h) / (a[2] * a[3] + b[2] * b[3] - w * h);
}

// Borda de uma máscara 0/≠0: pixel marcado com algum vizinho (4-conexo) desmarcado.
function edges(mask, W, H) {
  const e = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1 || !mask[i - 1] || !mask[i + 1] || !mask[i - W] || !mask[i + W]) e[i] = 1;
    }
  }
  return e;
}

async function evaluate(id) {
  const meta = JSON.parse(fs.readFileSync(path.join(DATA, id, 'vistas.json'), 'utf8'));
  const img = { width: meta.largura, height: meta.altura };
  const W = img.width;
  const H = img.height;
  const photos = meta.vistas.map((v) => jpeg.decode(fs.readFileSync(path.join(DATA, id, v.arquivo)), { useTArray: true, formatAsRGBA: true }));
  const angles = meta.vistas.map((v) => v.angulo);
  const boxes = meta.vistas.map((v) => v.caixa); // o app usa as caixas anotadas por padrão (datasetBoxes)

  let t = performance.now();
  const masks = photos.map((ph, i) => carMask({ data: new Uint8ClampedArray(ph.data.buffer), width: W, height: H }, grow(boxes[i], 0.04), seg).mask);
  const tMask = performance.now() - t;

  t = performance.now();
  const { cal, score: calScore } = calibrate({ angles, masks, img, focalPx: meta.focalPx, dir: meta.sentido, tolerance: defaults.tolerance, iterations: defaults.calibIterations });
  const tCal = performance.now() - t;

  t = performance.now();
  const views = angles.map((a) => viewMatrix(a, cal, img));
  const coarse = makeGrid(SEARCH_BOX, 64, 42, 45);
  const hull = initFromHull(coarse, carve(coarse, views, masks, img, { tolerance: defaults.tolerance }).occ);
  if (!hull) throw new Error(`${id}: escultura vazia`);
  const fit = fitCar({ views, masks, boxes, img, init: hull, tolerance: defaults.tolerance });
  const tFit = performance.now() - t;

  const rast = rasterizer(img, 64);
  const sh = shape(fit.params);
  const drawn = views.map((P) => {
    rast.draw(sh, P);
    const m = rast.buf.slice();
    rast.clear();
    return m;
  });
  const boxView = drawn.map((m, i) => boxIoU(maskBox(m, W, H) ?? [0, 0, 1, 1], boxes[i]));

  const { dims } = moldDims(fit.params, meta.comprimento);
  const real = meta.real ?? {};
  const err = (a, b) => (b ? (a - b) / b : null);
  const result = {
    id,
    nome: meta.nome,
    iou: fit.iou,
    iouMin: Math.min(...fit.perView),
    perView: fit.perView,
    caixa: boxView.reduce((a, b) => a + b, 0) / boxView.length,
    caixaMin: Math.min(...boxView),
    caixaPorVista: boxView,
    calScore,
    dims,
    erro: { largura: err(dims.width, real.largura), altura: err(dims.height, real.altura), entreEixos: err(dims.wheelbase, real.entreEixos) },
    segundos: { mascaras: tMask / 1000, calibracao: tCal / 1000, molde: tFit / 1000 },
  };

  // Folha de contato: 6 × 4 vistas.
  const rows = Math.ceil(photos.length / COLS);
  const sheet = Buffer.alloc(COLS * W * rows * H * 4);
  photos.forEach((ph, i) => {
    const moldEdge = edges(drawn[i], W, H);
    const maskEdge = edges(masks[i], W, H);
    const ox = (i % COLS) * W;
    const oy = Math.floor(i / COLS) * H;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const s = (y * W + x) * 4;
        const d = ((oy + y) * COLS * W + ox + x) * 4;
        let rgb = [ph.data[s] * 0.55, ph.data[s + 1] * 0.55, ph.data[s + 2] * 0.55];
        if (maskEdge[y * W + x]) rgb = [57, 208, 216];
        if (moldEdge[y * W + x]) rgb = maskEdge[y * W + x] ? [255, 255, 255] : [255, 60, 200];
        sheet[d] = rgb[0];
        sheet[d + 1] = rgb[1];
        sheet[d + 2] = rgb[2];
        sheet[d + 3] = 255;
      }
    }
  });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${id}.jpg`), jpeg.encode({ data: sheet, width: COLS * W, height: rows * H }, 85).data);
  return result;
}

const pct = (v) => (v === null || v === undefined ? '   –  ' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`.padStart(6));

await loadOpenCV();
const results = [];
for (const id of ids) {
  const r = await evaluate(id);
  results.push(r);
  console.log(
    `${r.id} ${r.nome.padEnd(32)} IoU ${(r.iou * 100).toFixed(1)}% (pior ${(r.iouMin * 100).toFixed(1)}%) · caixa ${(r.caixa * 100).toFixed(1)}% (pior ${(r.caixaMin * 100).toFixed(1)}%) · calib ${(r.calScore * 100).toFixed(1)}%` +
      ` · L ${r.dims.width.toFixed(2)} ${pct(r.erro.largura)} · A ${r.dims.height.toFixed(2)} ${pct(r.erro.altura)} · EE ${r.dims.wheelbase.toFixed(2)} ${pct(r.erro.entreEixos)}` +
      ` · ${(r.segundos.mascaras + r.segundos.calibracao + r.segundos.molde).toFixed(1)} s`,
  );
}
const mean = (f) => results.reduce((s, r) => s + f(r), 0) / results.length;
const absErr = (r) => (Math.abs(r.erro.largura ?? 0) + Math.abs(r.erro.altura ?? 0) + Math.abs(r.erro.entreEixos ?? 0)) / 3;
console.log(`média: IoU ${(mean((r) => r.iou) * 100).toFixed(1)}% · caixa ${(mean((r) => r.caixa) * 100).toFixed(1)}% · erro médio das medidas ${(mean(absErr) * 100).toFixed(1)}%`);
console.log(`folhas de contato em ${path.relative(ROOT, OUT)}/ (ciano: máscara; magenta: molde; branco: as duas)`);
if (jsonPath) fs.writeFileSync(jsonPath, JSON.stringify(results, null, 1));
