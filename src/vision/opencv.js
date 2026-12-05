// OpenCV.js: carregamento e pipeline de PDI que extrai a "planta" lateral do carro.
let cv = null;

export async function loadOpenCV() {
  const { cvModule: mod } = await import('./opencv-lib.js');
  if (mod instanceof Promise) cv = await mod;
  else if (mod.Mat) cv = mod;
  else {
    await new Promise((resolve) => (mod.onRuntimeInitialized = resolve));
    cv = mod;
  }
  return cv;
}

// O GrabCut começa os modelos de cor com k-means, que usa o gerador aleatório global do OpenCV: sem fixar a semente, o
// resultado depende de quantas chamadas vieram antes. Fixada a cada nova sequência, as mesmas fotos dão o mesmo gêmeo.
export function seedRandom(seed = 1) {
  cv.setRNGSeed(seed);
}

function clampRect(x, y, w, h, W, H) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(W, Math.ceil(x + w));
  const y1 = Math.min(H, Math.ceil(y + h));
  return new cv.Rect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
}

// Escolhe uma roda na metade esquerda e outra na direita. Hough devolve os círculos do mais forte para o mais fraco.
function pickWheels(data, band, rect) {
  const bottom = rect.y + rect.height;
  const found = { left: null, right: null };
  for (let i = 0; i < data.length; i += 3) {
    const x = data[i] + band.x;
    const y = data[i + 1] + band.y;
    const r = data[i + 2];
    if (bottom - (y + r) > rect.height * 0.15) continue; // roda precisa encostar no chão
    const side = x < rect.x + rect.width / 2 ? 'left' : 'right';
    if (!found[side]) found[side] = { x, y, r, source: 'Hough' };
  }
  const refR = found.left?.r ?? found.right?.r ?? rect.height * 0.17;
  for (const [side, fx] of [['left', 0.19], ['right', 0.81]]) {
    if (!found[side]) found[side] = { x: rect.x + rect.width * fx, y: bottom - refR, r: refR, source: 'estimada' };
  }
  return [found.left, found.right];
}

// Passos 1 a 3, comuns aos dois modos: suavização, GrabCut iniciado pela caixa da IA e morfologia.
// `keep` registra cada Mat criado para o chamador liberar no fim.
// prior (opcional): máscara 0/1 do DeepLab. Com ela, o GrabCut começa de rótulos em vez de só da caixa: fora da caixa é
// fundo certo, o miolo do que a rede marcou é carro certo, o resto dela é provável carro e o resto da caixa, provável
// fundo.
function segment(src, bbox, p, keep, prior) {
  const W = src.cols;
  const H = src.rows;
  const rgb = keep(new cv.Mat());
  cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);

  // 1) Suavização: reduz ruído e reflexos antes de segmentar.
  const smooth = keep(new cv.Mat());
  const k = p.blurSize | 1;
  if (p.blur === 'bilateral') cv.bilateralFilter(rgb, smooth, k, p.sigmaColor, p.sigmaColor, cv.BORDER_DEFAULT);
  else if (p.blur === 'mediana') cv.medianBlur(rgb, smooth, k);
  else cv.GaussianBlur(rgb, smooth, new cv.Size(k, k), 0, 0, cv.BORDER_DEFAULT);

  // 2) Segmentação: GrabCut iniciado pela caixa da IA, num ROI reduzido para caber no orçamento de tempo.
  const [bx, by, bw, bh] = bbox;
  const roi = clampRect(bx - bw * p.bboxMargin, by - bh * p.bboxMargin, bw * (1 + 2 * p.bboxMargin), bh * (1 + 2 * p.bboxMargin), W, H);
  const s = Math.min(1, p.gcMaxWidth / roi.width);
  const small = keep(new cv.Mat());
  const roiMat = keep(smooth.roi(roi));
  cv.resize(roiMat, small, new cv.Size(Math.max(8, Math.round(roi.width * s)), Math.max(8, Math.round(roi.height * s))), 0, 0, cv.INTER_AREA);
  // Tudo fora deste retângulo é tratado como fundo; deixa 2 px de borda para sempre haver amostras de fundo.
  const ix = Math.max(2, Math.round((bx - roi.x) * s));
  const iy = Math.max(2, Math.round((by - roi.y) * s));
  const inner = new cv.Rect(ix, iy, Math.max(4, Math.min(small.cols - 2, Math.round((bx - roi.x + bw) * s)) - ix), Math.max(4, Math.min(small.rows - 2, Math.round((by - roi.y + bh) * s)) - iy));
  const gcMask = keep(new cv.Mat());
  const bgd = keep(new cv.Mat());
  const fgd = keep(new cv.Mat());
  const labels = prior ? priorLabels(prior, W, H, roi, small, inner, keep) : null;
  if (labels) {
    labels.copyTo(gcMask);
    cv.grabCut(small, gcMask, inner, bgd, fgd, p.gcIterations, cv.GC_INIT_WITH_MASK);
  } else {
    cv.grabCut(small, gcMask, inner, bgd, fgd, p.gcIterations, cv.GC_INIT_WITH_RECT);
  }
  const fgSmall = keep(new cv.Mat(gcMask.rows, gcMask.cols, cv.CV_8UC1));
  const gd = gcMask.data;
  const fd = fgSmall.data;
  for (let i = 0; i < gd.length; i++) fd[i] = gd[i] === cv.GC_FGD || gd[i] === cv.GC_PR_FGD ? 255 : 0;
  const fgRoi = keep(new cv.Mat());
  cv.resize(fgSmall, fgRoi, new cv.Size(roi.width, roi.height), 0, 0, cv.INTER_LINEAR);
  cv.threshold(fgRoi, fgRoi, 127, 255, cv.THRESH_BINARY);
  const mask = keep(cv.Mat.zeros(H, W, cv.CV_8UC1));
  const maskRoi = keep(mask.roi(roi));
  fgRoi.copyTo(maskRoi);

  // 3) Morfologia: fechamento tapa vidros e reflexos; abertura tira ilhas de ruído.
  const kernel = keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(p.morphSize, p.morphSize)));
  cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, kernel);
  cv.morphologyEx(mask, mask, cv.MORPH_OPEN, kernel);
  return { smooth, mask };
}

// Rótulos iniciais do GrabCut a partir do prior, já no ROI reduzido; null se a rede não viu carro dentro da caixa.
function priorLabels(prior, W, H, roi, small, inner, keep) {
  const full = keep(new cv.Mat(H, W, cv.CV_8UC1));
  for (let i = 0; i < prior.length; i++) full.data[i] = prior[i] ? 255 : 0;
  const resized = keep(new cv.Mat());
  cv.resize(keep(full.roi(roi)), resized, new cv.Size(small.cols, small.rows), 0, 0, cv.INTER_NEAREST);
  // Só o maior pedaço conectado dentro da caixa: a rede também marca os carros estacionados ao fundo.
  const comp = keep(new cv.Mat());
  const stats = keep(new cv.Mat());
  const cents = keep(new cv.Mat());
  const n = cv.connectedComponentsWithStats(resized, comp, stats, cents, 8, cv.CV_32S);
  const inside = new Array(n).fill(0);
  for (let y = inner.y; y < inner.y + inner.height; y++) {
    for (let x = inner.x; x < inner.x + inner.width; x++) inside[comp.data32S[y * small.cols + x]]++;
  }
  let main = 0;
  for (let c = 1; c < n; c++) if (inside[c] > (main ? inside[main] : 0)) main = c;
  for (let i = 0; i < resized.data.length; i++) resized.data[i] = main && comp.data32S[i] === main ? 255 : 0;
  const r = Math.max(1, Math.round(0.04 * Math.min(inner.width, inner.height)));
  const core = keep(new cv.Mat());
  cv.erode(resized, core, keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(2 * r + 1, 2 * r + 1))));
  const labels = keep(new cv.Mat(small.rows, small.cols, cv.CV_8UC1));
  let car = 0;
  for (let y = 0; y < small.rows; y++) {
    for (let x = 0; x < small.cols; x++) {
      const i = y * small.cols + x;
      const inBox = x >= inner.x && x < inner.x + inner.width && y >= inner.y && y < inner.y + inner.height;
      let l = cv.GC_BGD;
      if (inBox) l = core.data[i] ? cv.GC_FGD : resized.data[i] ? cv.GC_PR_FGD : cv.GC_PR_BGD;
      if (inBox && resized.data[i]) car++;
      labels.data[i] = l;
    }
  }
  return car > 0.1 * inner.width * inner.height ? labels : null;
}

// Recebe o quadro (canvas), a caixa do carro vinda da IA e os parâmetros da interface.
// Desenha a máscara e as bordas nos canvases de `out` e devolve a geometria e a cor extraídas.
export function analyzeCar(canvas, bbox, p, out, prior) {
  const t0 = performance.now();
  const mats = [];
  const keep = (m) => (mats.push(m), m);
  try {
    const src = keep(cv.imread(canvas));
    const W = src.cols;
    const H = src.rows;
    const { smooth, mask } = segment(src, bbox, p, keep, prior);

    // 4) Contorno externo do maior objeto, simplificado, e momentos (centróide).
    const contours = keep(new cv.MatVector());
    const hierarchy = keep(new cv.Mat());
    cv.findContours(mask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    let best = -1;
    let bestArea = 0;
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const a = cv.contourArea(c);
      if (a > bestArea) {
        bestArea = a;
        best = i;
      }
      c.delete();
    }
    if (best < 0 || bestArea < 0.01 * W * H) return null;
    const contour = keep(contours.get(best));
    const approx = keep(new cv.Mat());
    cv.approxPolyDP(contour, approx, p.approxEps * cv.arcLength(contour, true), true);
    const pts = approx.data32S;
    const polygon = [];
    for (let i = 0; i < pts.length; i += 2) polygon.push([pts[i], pts[i + 1]]);
    const rect = cv.boundingRect(contour);
    const m = cv.moments(contour, false);
    const centroid = { x: m.m10 / m.m00, y: m.m01 / m.m00 };

    const carMask = keep(cv.Mat.zeros(H, W, cv.CV_8UC1));
    cv.drawContours(carMask, contours, best, new cv.Scalar(255), -1);
    cv.imshow(out.mask, carMask);
    const maskCrop = keep(carMask.roi(rect));
    cv.imshow(out.maskCrop, maskCrop);

    // 5) Bordas (Canny) só dentro do carro: viram a textura "blueprint".
    const gray = keep(new cv.Mat());
    cv.cvtColor(smooth, gray, cv.COLOR_RGB2GRAY);
    const edges = keep(new cv.Mat());
    cv.Canny(gray, edges, p.cannyLow, p.cannyHigh);
    cv.bitwise_and(edges, carMask, edges);
    const edgesCrop = keep(edges.roi(rect));
    cv.imshow(out.edges, edgesCrop);

    // 6) Rodas: transformada de Hough para círculos na faixa de baixo do carro.
    const bandTop = Math.round(rect.height * 0.4);
    const band = new cv.Rect(rect.x, rect.y + bandTop, rect.width, rect.height - bandTop);
    const grayBand = keep(gray.roi(band));
    const bandBlur = keep(new cv.Mat());
    cv.medianBlur(grayBand, bandBlur, 5);
    const circles = keep(new cv.Mat());
    cv.HoughCircles(bandBlur, circles, cv.HOUGH_GRADIENT, 1, rect.width * 0.35, p.cannyHigh, p.houghAccum, Math.round(rect.height * 0.12), Math.round(rect.height * 0.32));
    const wheels = pickWheels(circles.data32F, band, rect);

    // 7) Cor: pixels do carro em Lab, agrupados por k-means; o maior grupo é a pintura.
    const lab = keep(new cv.Mat());
    cv.cvtColor(smooth, lab, cv.COLOR_RGB2Lab);
    const step = Math.max(1, Math.round(Math.sqrt((rect.width * rect.height) / 3000)));
    const values = [];
    for (let y = rect.y; y < rect.y + rect.height; y += step) {
      for (let x = rect.x; x < rect.x + rect.width; x += step) {
        const i = y * W + x;
        if (mask.data[i]) values.push(lab.data[i * 3], lab.data[i * 3 + 1], lab.data[i * 3 + 2]);
      }
    }
    const palette = paintPalette(values, p.kClusters);

    return { polygon, rect, centroid, wheels, palette, ms: performance.now() - t0 };
  } finally {
    for (const mat of mats) mat.delete();
  }
}

// Máscara do carro para o modo 360°. Depois do GrabCut, fica só o maior objeto (preenchido) e, na parte de cima do
// carro, a envoltória convexa: vidro escuro costuma sair como fundo e abriria um buraco no teto da escultura.
// Devolve a máscara (0/255, um byte por pixel) e o contorno simplificado para desenhar por cima da foto.
export function carMask(imageData, bbox, p, prior) {
  const t0 = performance.now();
  const mats = [];
  const keep = (m) => (mats.push(m), m);
  try {
    const src = keep(cv.matFromImageData(imageData));
    const { mask } = segment(src, bbox, p, keep, prior);
    return { ...finishMask(mask, p, keep), ms: performance.now() - t0 };
  } finally {
    for (const mat of mats) mat.delete();
  }
}

// Segunda passada do 360°, guiada pelo gêmeo: `prior` é a silhueta do molde ajustado projetada nesta vista (0/≠0) e
// `previous`, a máscara da primeira passada. O GrabCut recomeça de uma máscara de rótulos em vez da caixa:
// - fundo certo: longe da silhueta do molde (tira reflexo no piso, sombra e pedaços do cenário);
// - carro certo: miolo da silhueta (erodida) onde a primeira máscara também viu carro;
// - provável carro: o resto da silhueta (vidro escuro, pneu, para-choque da cor do piso);
// - provável fundo: a faixa em volta da silhueta, onde o molde pode ter errado por pouco.
// Como as 24 silhuetas vêm do mesmo sólido, as máscaras passam a concordar entre si.
export function refineMask(imageData, prior, previous, p) {
  const t0 = performance.now();
  const mats = [];
  const keep = (m) => (mats.push(m), m);
  try {
    const src = keep(cv.matFromImageData(imageData));
    const W = src.cols;
    const H = src.rows;
    const priorMat = keep(new cv.Mat(H, W, cv.CV_8UC1));
    let x0 = W;
    let y0 = H;
    let x1 = -1;
    let y1 = -1;
    for (let i = 0; i < prior.length; i++) {
      if (!prior[i]) {
        priorMat.data[i] = 0;
        continue;
      }
      priorMat.data[i] = 255;
      const x = i % W;
      const y = (i - x) / W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (x1 < 0) return { mask: previous.slice(), polygon: [], ms: performance.now() - t0 };
    const size = Math.min(x1 - x0, y1 - y0);
    const ring = (r) => keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(2 * r + 1, 2 * r + 1)));
    const erodeR = Math.max(1, Math.round(p.refineCore * size));
    const bandR = Math.max(2, Math.round(p.refineBand * size));
    const inner = keep(new cv.Mat());
    cv.erode(priorMat, inner, ring(erodeR));
    const outer = keep(new cv.Mat());
    cv.dilate(priorMat, outer, ring(bandR));

    const labels = keep(new cv.Mat(H, W, cv.CV_8UC1));
    const L = labels.data;
    for (let i = 0; i < L.length; i++) {
      if (!outer.data[i]) L[i] = cv.GC_BGD;
      else if (inner.data[i] && previous[i]) L[i] = cv.GC_FGD;
      else if (priorMat.data[i]) L[i] = cv.GC_PR_FGD;
      else L[i] = cv.GC_PR_BGD;
    }

    const rgb = keep(new cv.Mat());
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    const smooth = keep(new cv.Mat());
    const k = p.blurSize | 1;
    if (p.blur === 'bilateral') cv.bilateralFilter(rgb, smooth, k, p.sigmaColor, p.sigmaColor, cv.BORDER_DEFAULT);
    else if (p.blur === 'mediana') cv.medianBlur(rgb, smooth, k);
    else cv.GaussianBlur(rgb, smooth, new cv.Size(k, k), 0, 0, cv.BORDER_DEFAULT);

    // ROI com folga para o GrabCut ter amostras de fundo em volta; mesma redução de escala da primeira passada.
    const pad = 2 * bandR + 4;
    const roi = clampRect(x0 - pad, y0 - pad, x1 - x0 + 1 + 2 * pad, y1 - y0 + 1 + 2 * pad, W, H);
    const s = Math.min(1, p.gcMaxWidth / roi.width);
    const size2 = new cv.Size(Math.max(8, Math.round(roi.width * s)), Math.max(8, Math.round(roi.height * s)));
    const small = keep(new cv.Mat());
    cv.resize(keep(smooth.roi(roi)), small, size2, 0, 0, cv.INTER_AREA);
    const gcMask = keep(new cv.Mat());
    cv.resize(keep(labels.roi(roi)), gcMask, size2, 0, 0, cv.INTER_NEAREST);
    const bgd = keep(new cv.Mat());
    const fgd = keep(new cv.Mat());
    cv.grabCut(small, gcMask, new cv.Rect(0, 0, 1, 1), bgd, fgd, p.gcIterations, cv.GC_INIT_WITH_MASK);
    const fgSmall = keep(new cv.Mat(gcMask.rows, gcMask.cols, cv.CV_8UC1));
    for (let i = 0; i < gcMask.data.length; i++) fgSmall.data[i] = gcMask.data[i] === cv.GC_FGD || gcMask.data[i] === cv.GC_PR_FGD ? 255 : 0;
    const fgRoi = keep(new cv.Mat());
    cv.resize(fgSmall, fgRoi, new cv.Size(roi.width, roi.height), 0, 0, cv.INTER_LINEAR);
    cv.threshold(fgRoi, fgRoi, 127, 255, cv.THRESH_BINARY);
    const mask = keep(cv.Mat.zeros(H, W, cv.CV_8UC1));
    fgRoi.copyTo(keep(mask.roi(roi)));
    const kernel = keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(p.morphSize, p.morphSize)));
    cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, kernel);
    cv.morphologyEx(mask, mask, cv.MORPH_OPEN, kernel);
    return { ...finishMask(mask, p, keep), ms: performance.now() - t0 };
  } finally {
    for (const mat of mats) mat.delete();
  }
}

// Maior objeto da máscara, preenchido, com a envoltória convexa acima de `convexTop` da altura (vidro escuro do teto).
function finishMask(mask, p, keep) {
  const W = mask.cols;
  const H = mask.rows;
  const contours = keep(new cv.MatVector());
  const hierarchy = keep(new cv.Mat());
  cv.findContours(mask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let best = -1;
  let bestArea = 0;
  for (let i = 0; i < contours.size(); i++) {
    const c = contours.get(i);
    const a = cv.contourArea(c);
    if (a > bestArea) {
      bestArea = a;
      best = i;
    }
    c.delete();
  }
  const out = new Uint8Array(W * H);
  if (best < 0) return { mask: out, polygon: [] };
  const filled = keep(cv.Mat.zeros(H, W, cv.CV_8UC1));
  cv.drawContours(filled, contours, best, new cv.Scalar(255), -1);
  const contour = keep(contours.get(best));
  const hull = keep(new cv.Mat());
  cv.convexHull(contour, hull, false, true);
  const hulls = keep(new cv.MatVector());
  hulls.push_back(hull);
  const hullMask = keep(cv.Mat.zeros(H, W, cv.CV_8UC1));
  cv.drawContours(hullMask, hulls, 0, new cv.Scalar(255), -1);
  const rect = cv.boundingRect(contour);
  const cut = Math.round(rect.y + rect.height * p.convexTop) * W; // abaixo disso ficam as rodas: sem envoltória
  out.set(filled.data);
  for (let i = 0; i < cut; i++) if (hullMask.data[i]) out[i] = 255;
  const approx = keep(new cv.Mat());
  cv.approxPolyDP(contour, approx, 0.004 * cv.arcLength(contour, true), true);
  const polygon = [];
  for (let i = 0; i < approx.data32S.length; i += 2) polygon.push([approx.data32S[i], approx.data32S[i + 1]]);
  return { mask: out, polygon };
}

// Paleta do carro: k-means nos pixels em Lab (L, a, b seguidos em `values`), do maior grupo para o menor.
// O maior grupo é a pintura; vidro, pneu e reflexo ficam nos outros.
export function paintPalette(values, k) {
  const mats = [];
  const keep = (m) => (mats.push(m), m);
  try {
    const palette = [];
    const n = values.length / 3;
    const K = Math.min(k, n);
    if (K > 0) {
      const samples = keep(cv.matFromArray(n, 3, cv.CV_32F, values));
      const labels = keep(new cv.Mat());
      const centers = keep(new cv.Mat());
      const criteria = new cv.TermCriteria(cv.TermCriteria_EPS + cv.TermCriteria_MAX_ITER, 10, 1.0);
      cv.kmeans(samples, K, labels, criteria, 2, cv.KMEANS_PP_CENTERS, centers);
      const counts = new Array(K).fill(0);
      for (const l of labels.data32S) counts[l]++;
      const centerLab = keep(cv.matFromArray(1, K, cv.CV_8UC3, Array.from(centers.data32F, Math.round)));
      const centerRgb = keep(new cv.Mat());
      cv.cvtColor(centerLab, centerRgb, cv.COLOR_Lab2RGB);
      for (let i = 0; i < K; i++) {
        const lab = Array.from(centers.data32F.slice(i * 3, i * 3 + 3));
        palette.push({ rgb: Array.from(centerRgb.data.slice(i * 3, i * 3 + 3)), lab, share: counts[i] / n });
      }
      palette.sort((a, b) => b.share - a.share);
    }
    return palette;
  } finally {
    for (const mat of mats) mat.delete();
  }
}

// Amostra em Lab dos pixels de carro (máscara ≠ 0) de uma foto, uns `max` no máximo, para a paleta do 360°.
// band: faixa da altura do carro na foto, de cima para baixo, de onde a amostra sai. A lataria fica entre a linha dos
// vidros e as rodas; acima há vidro e, abaixo, pneu e sombra, escuros, que somados passam da pintura.
export function labSamples(imageData, mask, { band = [0, 1], max = 3000 } = {}) {
  const W = imageData.width;
  const src = cv.matFromImageData(imageData);
  const rgb = new cv.Mat();
  const lab = new cv.Mat();
  try {
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
    let top = Infinity;
    let bottom = -1;
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      top = Math.min(top, Math.floor(i / W));
      bottom = Math.floor(i / W);
    }
    const from = Math.ceil(top + band[0] * (bottom - top)) * W;
    const to = Math.min(mask.length, (Math.floor(top + band[1] * (bottom - top)) + 1) * W);
    let area = 0;
    for (let i = from; i < to; i++) if (mask[i]) area++;
    const step = Math.max(1, Math.round(area / max));
    const values = [];
    let seen = 0;
    for (let i = from; i < to; i++) {
      if (mask[i] && seen++ % step === 0) values.push(lab.data[3 * i], lab.data[3 * i + 1], lab.data[3 * i + 2]);
    }
    return values;
  } finally {
    src.delete();
    rgb.delete();
    lab.delete();
  }
}

// Cor da pintura na paleta: entre os grupos com pelo menos 15% dos pixels, o de cor mais forte (croma em Lab). Vidro,
// pneu e sombra são escuros e sem cor; em carro branco, preto ou prata nenhum grupo tem cor, e fica o maior.
export function paintColor(palette) {
  const chroma = ({ lab }) => Math.hypot(lab[1] - 128, lab[2] - 128); // Lab de 8 bits: a e b vêm somados de 128
  const colored = palette.filter((c) => c.share >= 0.15 && chroma(c) >= 15);
  if (!colored.length) return palette[0]?.rgb ?? null;
  return colored.reduce((a, b) => (chroma(b) > chroma(a) ? b : a)).rgb;
}
