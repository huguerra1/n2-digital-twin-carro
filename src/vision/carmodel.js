// Molde paramétrico de carro ajustado às silhuetas (modo 360°). JS puro: roda no worker e no node (testes).
//
// Em vez de esculpir um bloco, o carro é descrito por 22 números: pose na plataforma, medidas, perfil lateral (frente,
// capô, para-brisa, teto, vidro traseiro, traseira), arredondamento e rodas. O ajuste procura os números que fazem a
// silhueta do molde cobrir a máscara do OpenCV em cada foto, com o mesmo Nelder–Mead da calibração da câmera.
//
// Referencial local do carro: x para a frente, y para cima (y = 0 no chão), z para o lado. A pose (x0, z0, guinada e
// altura do chão) leva esse referencial para o da calibração, em que a câmera fica a 1 do eixo da plataforma.
import { nelderMead } from './hull.js';

// [nome, mínimo, máximo]. Pose e medidas em unidades da calibração; o resto são frações ou expoentes.
export const SPEC = [
  ['x0', -0.4, 0.4],
  ['z0', -0.4, 0.4],
  ['yaw', -0.4, 0.4], // guinada (rad)
  ['yg', -0.3, 0.45], // altura do chão
  ['length', 0.05, 1.2],
  ['width', 0.02, 0.6],
  ['roof', -0.2, 0.9], // altura do teto; a altura do carro é teto − chão, para o chão mexer sem levar o teto
  ['clearance', 0.03, 0.35], // soleira, fração da altura
  ['nose', 0.15, 0.85], // altura da frente (borda do capô), fração da altura
  ['hood', 0.25, 0.9], // base do para-brisa (linha de cintura), fração da altura
  ['cowl', 0.03, 0.5], // posição da base do para-brisa, fração do comprimento a partir da frente
  ['roofFront', 0.1, 0.75], // início do teto
  ['roofRear', 0.3, 0.985], // fim do teto
  ['roofDrop', 0.5, 1], // altura do teto no fim, fração da altura
  ['deck', 0.4, 0.99], // base do vidro traseiro
  ['tail', 0.2, 0.95], // altura da traseira, fração da altura
  ['plan', 2, 14], // cantos vistos de cima: 2 é elipse, 14 é quase retângulo
  ['tumble', 0.45, 1], // largura do teto / largura da carroceria
  ['round', 2, 14], // cantos da seção transversal
  ['wheel', 0.064, 0.086], // raio da roda, fração do comprimento (de 0,068 a 0,080 nos 4 carros do dataset)
  ['axleF', 0.12, 0.26], // eixo dianteiro, fração do comprimento a partir da frente (balanço de carro real)
  ['axleR', 0.12, 0.26], // eixo traseiro, fração do comprimento a partir de trás
  ['skirt', 0, 1], // quanto do vão sob a soleira, entre os eixos, sai como sombra na máscara (1: até o chão)
  ['mirror', 0, 0.14], // quanto cada retrovisor sai da lateral, fração da largura: sem ele o corpo engorda para cobri-lo
];
const KEYS = SPEC.map(([k]) => k);
const POSE = [0, 1, 2, 3, 4, 5, 6]; // pose e medidas: primeira etapa do ajuste
const TIRE = 0.12; // largura do pneu, fração da largura do carro
const ROOF_RAIL = 0.06; // faixa de lataria entre a janela lateral e o teto, fração da altura
const ARCH = 1.12; // raio da caixa de roda / raio da roda
const FIT = { stations: 24, ring: 16, wheelSeg: 12 };
const MESH = { stations: 96, ring: 48, wheelSeg: 32 };

export const encode = (p) => KEYS.map((k) => p[k]);

// Vetor do otimizador → parâmetros dentro dos limites e na ordem certa ao longo do carro.
export function decode(x) {
  const p = {};
  SPEC.forEach(([k, lo, hi], i) => (p[k] = Math.min(hi, Math.max(lo, x[i]))));
  p.height = Math.max(0.02, p.roof - p.yg);
  p.roofFront = Math.max(p.roofFront, p.cowl + 0.03);
  p.roofRear = Math.min(0.985, Math.max(p.roofRear, p.roofFront + 0.05));
  p.deck = Math.min(0.995, Math.max(p.deck, p.roofRear + 0.005));
  p.nose = Math.max(p.nose, p.clearance + 0.05);
  p.tail = Math.max(p.tail, p.clearance + 0.05);
  p.hood = Math.max(p.hood, p.clearance + 0.1);
  return p;
}

// Quanto o vetor saiu dos limites: soma à perda para o Nelder–Mead não vagar onde o decode corta.
function penalty(x) {
  let s = 0;
  SPEC.forEach(([, lo, hi], i) => (s += Math.max(0, lo - x[i], x[i] - hi) / (hi - lo)));
  return s;
}

// Interpolação cúbica monótona (Fritsch–Carlson): liga os pontos do perfil sem ondular nem passar do teto.
function pchip(xs, ys) {
  const n = xs.length;
  const h = [];
  const d = [];
  for (let i = 0; i < n - 1; i++) {
    h[i] = xs[i + 1] - xs[i];
    d[i] = (ys[i + 1] - ys[i]) / h[i];
  }
  const m = [d[0]];
  for (let i = 1; i < n - 1; i++) {
    m[i] = d[i - 1] * d[i] <= 0 ? 0 : (3 * (h[i - 1] + h[i])) / ((2 * h[i] + h[i - 1]) / d[i - 1] + (h[i] + 2 * h[i - 1]) / d[i]);
  }
  m[n - 1] = d[n - 2];
  return (x) => {
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const t = Math.min(1, Math.max(0, (x - xs[i]) / h[i]));
    const t2 = t * t;
    const t3 = t2 * t;
    const y = (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i] + (3 * t2 - 2 * t3) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1];
    return Math.min(Math.max(ys[i], ys[i + 1]), Math.max(Math.min(ys[i], ys[i + 1]), y));
  };
}

// Perfil lateral: altura do topo (fração da altura) em s = 0 na frente até s = 1 na traseira.
export const topProfile = (p) => pchip([0, p.cowl, p.roofFront, p.roofRear, p.deck, 1], [p.nose, p.hood, 1, p.roofDrop, p.tail, p.tail]);

// Seções transversais (anéis) da carroceria, da frente para trás, as rodas e os retrovisores, no referencial local.
// Vista de cima, a carroceria é uma superelipse; cada seção é outra superelipse, que afina acima da linha de cintura.
// Sobre cada eixo, a base da seção sobe em arco (caixa de roda), para a roda aparecer em vez de atravessar a lataria.
// p.topFn e p.bottomFn (opcionais, s = 0 na frente → fração da altura) trocam o perfil paramétrico por um perfil medido,
// como o contorno da foto no modo foto.
function geometry(p, { stations, ring }) {
  const L = p.length;
  const H = p.height;
  const half = p.width / 2;
  const belt = p.hood * H;
  const top = p.topFn ?? topProfile(p);
  const bottom = p.bottomFn ?? (() => p.clearance);
  const planW = (c) => half * Math.max(0, 1 - Math.abs(c) ** p.plan) ** (1 / p.plan);
  const eTop = 2 / p.round;
  const eBottom = 2 / 10; // embaixo a seção é quase reta: soleira e pneus vão até a largura toda
  const R = p.wheel * L;
  const axles = [L / 2 - p.axleF * L, -L / 2 + p.axleR * L];
  const archR = ARCH * R;
  const base = (x) => {
    let y = bottom(0.5 - x / L) * H;
    for (const xa of axles) {
      const dx = x - xa;
      if (Math.abs(dx) < archR) y = Math.max(y, R + Math.sqrt(archR * archR - dx * dx));
    }
    return y;
  };
  const rings = [];
  for (let i = 0; i <= stations; i++) {
    const c = Math.cos((Math.PI * i) / stations); // 1 na frente, −1 atrás: seções mais juntas nas pontas
    const w = planW(c);
    const yt0 = top((1 - c) / 2) * H;
    const yb = Math.min(base((c * L) / 2), yt0 - 0.08 * H); // a caixa de roda não passa do capô
    const yt = Math.max(yb + 0.02 * H, yt0);
    const ym = (yt + yb) / 2;
    const hh = (yt - yb) / 2;
    const pts = new Float64Array(ring * 3);
    for (let k = 0; k < ring; k++) {
      const a = (2 * Math.PI * k) / ring;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const e = sa > 0 ? eTop : eBottom;
      const y = ym + hh * Math.sign(sa) * Math.abs(sa) ** e;
      const taper = 1 - (1 - p.tumble) * Math.min(1, Math.max(0, (y - belt) / (H - belt)));
      pts[3 * k] = (c * L) / 2;
      pts[3 * k + 1] = y;
      pts[3 * k + 2] = w * taper * Math.sign(ca) * Math.abs(ca) ** e;
    }
    rings.push(pts);
  }
  const wheels = [];
  for (const x of axles) {
    const zOut = 0.97 * planW((2 * x) / L);
    for (const side of [1, -1]) wheels.push({ x, r: R, z0: side * (zOut - TIRE * p.width), z1: side * zOut });
  }
  // Retrovisores: caixas na linha de cintura, logo atrás da base do para-brisa.
  const xm = L / 2 - (p.cowl + 0.05) * L;
  const zIn = 0.8 * planW((2 * xm) / L);
  const zOut = planW((2 * xm) / L) + p.mirror * p.width;
  const mirrors = (p.mirror > 0.002 ? [1, -1] : []).map((side) => {
    const pts = new Float64Array(24);
    let k = 0;
    for (const x of [xm - 0.03 * L, xm + 0.03 * L]) for (const y of [belt, belt + 0.09 * H]) for (const z of [zIn, zOut]) pts.set([x, y, side * z], 3 * k++);
    return pts;
  });
  return { rings, wheels, mirrors };
}

// Leva pontos do referencial local para o da calibração (pose do molde).
function poser(p) {
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  return (src) => {
    const out = new Float64Array(src.length);
    for (let i = 0; i < src.length; i += 3) {
      const x = src[i];
      const z = src[i + 2];
      out[i] = p.x0 + c * x + s * z;
      out[i + 1] = p.yg + src[i + 1];
      out[i + 2] = p.z0 - s * x + c * z;
    }
    return out;
  };
}

// Pontos do molde no referencial da calibração: os anéis e os dois aros de cada roda.
export function shape(p, res = FIT) {
  const { rings, wheels, mirrors } = geometry(p, res);
  const pose = poser(p);
  const n = res.wheelSeg;
  // Sombra sob o carro, entre os eixos: na máscara, o vão da soleira até o chão costuma sair escuro, como carro.
  // Entra só na silhueta, não na malha.
  const ys = p.clearance * p.height * (1 - p.skirt);
  const [xf, xr] = [wheels[0].x, wheels[2].x];
  const withSkirt = (r) => {
    if (r[0] > xf || r[0] < xr) return r;
    let w = 0;
    for (let i = 2; i < r.length; i += 3) w = Math.max(w, Math.abs(r[i]));
    const out = new Float64Array(r.length + 6);
    out.set(r);
    out.set([r[0], ys, 0.9 * w, r[0], ys, -0.9 * w], r.length);
    return out;
  };
  return {
    mirrors: mirrors.map(pose),
    rings: rings.map((r) => pose(withSkirt(r))),
    wheels: wheels.map(({ x, r, z0, z1 }) => {
      const pts = new Float64Array(n * 6);
      for (let k = 0; k < n; k++) {
        const a = (2 * Math.PI * k) / n;
        for (const [j, z] of [[k, z0], [k + n, z1]]) {
          pts[3 * j] = x + r * Math.cos(a);
          pts[3 * j + 1] = r + r * Math.sin(a);
          pts[3 * j + 2] = z;
        }
      }
      return pose(pts);
    }),
  };
}

// Desenha silhuetas numa máscara (0/1). Cada trecho entre duas seções e cada roda é convexo, então a silhueta do
// molde é a união das envoltórias convexas dos pontos projetados de cada pedaço.
export function rasterizer(img, maxPoints = 64) {
  const W = img.width;
  const H = img.height;
  const buf = new Uint8Array(W * H);
  const pu = new Float64Array(maxPoints);
  const pv = new Float64Array(maxPoints);
  const idx = new Int32Array(maxPoints);
  const hu = new Float64Array(2 * maxPoints + 1);
  const hv = new Float64Array(2 * maxPoints + 1);
  const xl = new Float64Array(H);
  const xr = new Float64Array(H);
  let r0 = H;
  let r1 = -1;

  const project = (P, pts, at) => {
    for (let i = 0; i < pts.length; i += 3, at++) {
      const x = pts[i];
      const y = pts[i + 1];
      const z = pts[i + 2];
      const w = P[2][0] * x + P[2][1] * y + P[2][2] * z + P[2][3];
      pu[at] = (P[0][0] * x + P[0][1] * y + P[0][2] * z + P[0][3]) / w;
      pv[at] = (P[1][0] * x + P[1][1] * y + P[1][2] * z + P[1][3]) / w;
    }
    return at;
  };

  // Envoltória convexa (cadeia monótona) dos n pontos projetados; devolve quantos vértices ficaram em (hu, hv).
  const hull = (n) => {
    for (let i = 0; i < n; i++) idx[i] = i;
    const order = idx.subarray(0, n).sort((a, b) => pu[a] - pu[b] || pv[a] - pv[b]);
    let k = 0;
    const push = (i, floor) => {
      while (k >= floor + 2 && (hu[k - 1] - hu[k - 2]) * (pv[i] - hv[k - 2]) - (hv[k - 1] - hv[k - 2]) * (pu[i] - hu[k - 2]) <= 0) k--;
      hu[k] = pu[i];
      hv[k] = pv[i];
      k++;
    };
    for (let t = 0; t < n; t++) push(order[t], 0);
    const lower = k - 1;
    for (let t = n - 2; t >= 0; t--) push(order[t], lower);
    return k - 1; // o último vértice repete o primeiro
  };

  // Preenche o polígono convexo (hu, hv): pixel entra se o centro dele cai dentro.
  const fill = (m) => {
    let vmin = Infinity;
    let vmax = -Infinity;
    for (let i = 0; i < m; i++) {
      vmin = Math.min(vmin, hv[i]);
      vmax = Math.max(vmax, hv[i]);
    }
    const j0 = Math.max(0, Math.ceil(vmin - 0.5));
    const j1 = Math.min(H - 1, Math.ceil(vmax - 0.5) - 1);
    if (j1 < j0) return;
    for (let j = j0; j <= j1; j++) {
      xl[j] = Infinity;
      xr[j] = -Infinity;
    }
    for (let i = 0; i < m; i++) {
      let xa = hu[i];
      let ya = hv[i];
      let xb = hu[(i + 1) % m];
      let yb = hv[(i + 1) % m];
      if (ya === yb) continue;
      if (ya > yb) [xa, ya, xb, yb] = [xb, yb, xa, ya];
      const k = (xb - xa) / (yb - ya);
      const ja = Math.max(j0, Math.ceil(ya - 0.5));
      const jb = Math.min(j1, Math.ceil(yb - 0.5) - 1);
      for (let j = ja; j <= jb; j++) {
        const x = xa + (j + 0.5 - ya) * k;
        if (x < xl[j]) xl[j] = x;
        if (x > xr[j]) xr[j] = x;
      }
    }
    for (let j = j0; j <= j1; j++) {
      const a = Math.max(0, Math.ceil(xl[j] - 0.5));
      const b = Math.min(W - 1, Math.floor(xr[j] - 0.5));
      if (b >= a) buf.fill(1, j * W + a, j * W + b + 1);
    }
    r0 = Math.min(r0, j0);
    r1 = Math.max(r1, j1);
  };

  return {
    buf,
    // Silhueta do molde (pontos de `shape`) na vista P; devolve as linhas usadas [r0, r1].
    draw(sh, P) {
      for (let i = 0; i + 1 < sh.rings.length; i++) fill(hull(project(P, sh.rings[i + 1], project(P, sh.rings[i], 0))));
      for (const w of sh.wheels) fill(hull(project(P, w, 0)));
      for (const m of sh.mirrors ?? []) fill(hull(project(P, m, 0)));
      return [r0, r1];
    },
    clear() {
      if (r1 >= r0) buf.fill(0, r0 * W, (r1 + 1) * W);
      r0 = H;
      r1 = -1;
    },
  };
}

// Máscara do OpenCV pronta para comparar: 0/1, área e área acumulada por linha.
function prepareMask(mask, W, H) {
  const m01 = new Uint8Array(mask.length);
  const rows = new Int32Array(H + 1);
  for (let j = 0; j < H; j++) {
    let n = 0;
    for (let i = j * W; i < (j + 1) * W; i++) n += m01[i] = mask[i] ? 1 : 0;
    rows[j + 1] = rows[j] + n;
  }
  return { m01, rows, area: rows[H] };
}

// Compara a silhueta desenhada com a máscara: pixels que só um dos dois tem e a interseção.
function compare(buf, m, W, [r0, r1]) {
  let diff = 0;
  let inter = 0;
  let drawn = 0;
  if (r1 >= r0) {
    for (let i = r0 * W, e = (r1 + 1) * W; i < e; i++) {
      diff += buf[i] ^ m.m01[i];
      inter += buf[i] & m.m01[i];
      drawn += buf[i];
    }
  }
  const outside = m.area - (r1 >= r0 ? m.rows[r1 + 1] - m.rows[r0] : 0); // máscara fora das linhas desenhadas
  return { diff: diff + outside, iou: inter / (drawn + m.area - inter || 1) };
}

// Palpite inicial a partir da escultura grosseira (grade + ocupação do hull.js): pose pela análise de componentes
// principais, medidas pela caixa e o perfil lateral pelo topo da escultura na faixa do meio do carro.
export function initFromHull(grid, occ) {
  const pts = [];
  for (let k = 0; k < grid.nz; k++) {
    for (let j = 0; j < grid.ny; j++) {
      for (let i = 0; i < grid.nx; i++) {
        if (occ[(k * grid.ny + j) * grid.nx + i]) pts.push([grid.x0 + (i + 0.5) * grid.dx, grid.y0 + (j + 0.5) * grid.dy, grid.z0 + (k + 0.5) * grid.dz]);
      }
    }
  }
  if (pts.length < 50) return null;
  const mean = (f) => pts.reduce((s, q) => s + f(q), 0) / pts.length;
  const mx = mean((q) => q[0]);
  const mz = mean((q) => q[2]);
  const cxx = mean((q) => (q[0] - mx) ** 2);
  const czz = mean((q) => (q[2] - mz) ** 2);
  const cxz = mean((q) => (q[0] - mx) * (q[2] - mz));
  const yaw = -0.5 * Math.atan2(2 * cxz, cxx - czz); // eixo principal (o comprimento) vira o x local
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const local = pts.map(([x, y, z]) => [c * (x - mx) - s * (z - mz), y, s * (x - mx) + c * (z - mz)]);
  const range = (f, list = local) => list.reduce(([lo, hi], q) => [Math.min(lo, f(q)), Math.max(hi, f(q))], [Infinity, -Infinity]);
  const [xa, xb] = range((q) => q[0]);
  const [ya, yb] = range((q) => q[1]);
  const length = xb - xa;
  const height = yb - ya;
  // Largura medida abaixo dos retrovisores.
  const [za, zb] = range((q) => q[2], local.filter((q) => q[1] < ya + 0.5 * height));
  const xc = (xa + xb) / 2;
  const zc = (za + zb) / 2;
  const width = 0.97 * (zb - za);

  // Topo da escultura na faixa central, em 32 fatias da frente (s = 0) para trás, em altura absoluta.
  const bins = new Array(32).fill(-Infinity);
  for (const [x, y, z] of local) {
    if (Math.abs(z - zc) > 0.15 * width) continue;
    const b = Math.min(31, Math.floor(((xb - x) / length) * 32));
    bins[b] = Math.max(bins[b], y);
  }
  const samples = bins.map((y, b) => [(b + 0.5) / 32, y]).filter(([, y]) => y > -Infinity);
  const params = fitProfile({ x0: mx + c * xc + s * zc, z0: mz - s * xc + c * zc, yaw, yg: ya, length, width, roof: yb, ...TEMPLATE }, samples);
  return { params, samples, top: yb };
}

// Perfil lateral (8 números) que segue o topo da escultura; samples: [s, altura absoluta].
const PROFILE = ['nose', 'hood', 'cowl', 'roofFront', 'roofRear', 'roofDrop', 'deck', 'tail'];
function fitProfile(base, samples, iterations = 300) {
  const pts = samples.map(([t, y]) => [t, (y - base.yg) / (base.roof - base.yg)]).filter(([, f]) => f > 0);
  const withProfile = (v) => encode({ ...base, ...Object.fromEntries(PROFILE.map((k, i) => [k, v[i]])) });
  const err = (v) => {
    const x = withProfile(v);
    const top = topProfile(decode(x));
    return pts.reduce((e, [t, f]) => e + (top(t) - Math.min(1, f)) ** 2, 0) + penalty(x);
  };
  const best = nelderMead(err, PROFILE.map((k) => base[k]), PROFILE.map(() => 0.06), { iterations });
  return decode(withProfile(best.x));
}

// Carro genérico: ponto de partida do perfil, das rodas e dos arredondamentos.
const TEMPLATE = { mirror: 0.05, skirt: 0.5, clearance: 0.12, nose: 0.45, hood: 0.55, cowl: 0.27, roofFront: 0.45, roofRear: 0.8, roofDrop: 0.95, deck: 0.9, tail: 0.6, plan: 5, tumble: 0.8, round: 5, wheel: 0.075, axleF: 0.17, axleR: 0.17 };

// Ajusta o molde às máscaras. views: matrizes 3×4 das vistas calibradas; init: palpite (initFromHull).
// boxes: caixa do carro em cada foto [x, y, w, h], vinda da IA. O GrabCut às vezes corta os pneus escuros, então a
// base da caixa diz onde fica o chão. tolerance: quantas vistas, as piores, ficam fora da média.
// start: parâmetros de um ajuste anterior (segunda passada, com máscaras melhores); pula a etapa 0 e o `init`.
export function fitCar({ views, masks, boxes, img, init: hull, start, tolerance = 2, iterations = 300, onProgress }) {
  const W = img.width;
  const prepared = masks.map((m) => prepareMask(m, W, img.height));
  const rast = rasterizer(img, 2 * Math.max(FIT.ring + 2, FIT.wheelSeg));
  let evals = 0;
  let stage = 1;
  let best = { value: Infinity, x: encode(start ?? hull.params) };

  const perView = (p) => {
    const sh = shape(p);
    return views.map((P, i) => {
      const rows = rast.draw(sh, P);
      const r = compare(rast.buf, prepared[i], W, rows);
      rast.clear();
      const base = boxes ? Math.abs(rows[1] + 1 - (boxes[i][1] + boxes[i][3])) / boxes[i][3] : 0;
      return { loss: r.diff / prepared[i].area + base, iou: r.iou };
    });
  };
  const loss = (x) => {
    const losses = perView(decode(x)).map((r) => r.loss).sort((a, b) => a - b);
    const kept = losses.slice(0, Math.max(1, losses.length - tolerance));
    const value = kept.reduce((a, b) => a + b, 0) / kept.length + penalty(x);
    evals++;
    if (value < best.value) best = { value, x: x.slice() };
    if (evals % 40 === 0) onProgress?.({ evals, stage, loss: best.value, params: decode(best.x) });
    return value;
  };
  // Nelder–Mead só nos índices `keys`, com o resto parado.
  const search = (x, keys, steps, its) => {
    const f = (v) => loss(x.map((xi, i) => (keys.includes(i) ? v[keys.indexOf(i)] : xi)));
    const r = nelderMead(f, keys.map((i) => x[i]), keys.map((i) => steps[i]), { iterations: its });
    return x.map((xi, i) => (keys.includes(i) ? r.x[keys.indexOf(i)] : xi));
  };

  // Etapa 0: a escultura passa do chão (nenhuma câmera vê embaixo do carro) e inclui os retrovisores. Testa alguns
  // chãos e larguras, refazendo o perfil para cada um, e começa do que cobre melhor as máscaras.
  let init = start ?? hull.params;
  let initLoss = start ? loss(encode(start)) : Infinity;
  const h0 = init.height;
  for (const dy of start ? [] : [0, 0.05, 0.1, 0.15, 0.2, 0.25]) {
    for (const kw of [0.8, 0.9, 1]) {
      const yg = hull.params.yg + dy * h0;
      const p = fitProfile({ ...hull.params, yg, width: kw * hull.params.width }, hull.samples, 150);
      const v = loss(encode(p));
      if (v < initLoss) [init, initLoss] = [p, v];
    }
  }
  const L = init.length;
  const steps = SPEC.map(([k]) => ({ x0: 0.03 * L, z0: 0.03 * L, yaw: 0.04, yg: 0.02 * L, length: 0.04 * L, width: 0.03 * L, roof: 0.02 * L, plan: 1.5, round: 1.5 })[k] ?? 0.04);
  const ALL = SPEC.map((_, i) => i);
  search(encode(init), POSE, steps, Math.round(iterations / 2));
  stage = 2;
  search(best.x, ALL, steps, iterations);
  stage = 3;
  // Recomeçar do melhor ponto com um simplex menor tira o Nelder–Mead de vales rasos, como na calibração.
  search(best.x, ALL, steps.map((v) => v / 3), Math.round(iterations / 2));
  const params = decode(best.x);
  const views360 = perView(params);
  return { params, iou: views360.reduce((s, r) => s + r.iou, 0) / views360.length, perView: views360.map((r) => r.iou), evals };
}

// Malha do molde em metros, no referencial local (origem no chão, no centro do carro), para a cena.
// scale: metros por unidade da calibração. Devolve triângulos soltos, como o marching cubes, e duas marcas por vértice
// para o shader: `tire` (1 nas rodas: cor de pneu onde a máscara não cobre a roda) e `glass` (positivo nos vidros,
// pintados de preto: nas fotos eles só mostram reflexo do salão).
export function buildMesh(p, scale) {
  const { rings, wheels, mirrors } = geometry(p, MESH);
  const tris = [];
  const ns = rings.length;
  const nr = MESH.ring;
  const P = (i, k) => {
    const r = rings[i];
    const j = 3 * (k % nr);
    return [r[j] * scale, r[j + 1] * scale, r[j + 2] * scale];
  };
  // Normais suaves: média das normais das faces em volta de cada vértice da grade.
  const acc = rings.map(() => new Float64Array(nr * 3));
  const quads = [];
  for (let i = 0; i + 1 < ns; i++) {
    for (let k = 0; k < nr; k++) {
      const q = [[i, k], [i, k + 1], [i + 1, k + 1], [i + 1, k]];
      quads.push(q);
      const [a, b, c, d] = q.map(([si, ki]) => P(si, ki));
      const n = cross(sub(c, a), sub(d, b));
      for (const [si, ki] of q) for (let t = 0; t < 3; t++) acc[si][3 * (ki % nr) + t] += n[t];
    }
  }
  // Sentido das faces: o anel começa do lado +z, então a normal ali tem que apontar para +z.
  const mid = Math.floor(ns / 2);
  const flip = acc[mid][2] < 0;
  const N = (i, k) => {
    const v = acc[i].subarray(3 * (k % nr), 3 * (k % nr) + 3);
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return flip ? [-v[0] / l, -v[1] / l, -v[2] / l] : [v[0] / l, v[1] / l, v[2] / l];
  };
  // UV da carroceria: u ao longo do carro (estação), v em volta da seção (anel). Sem `% nr` no v, a costura do anel
  // fica em v = 1 em vez de um triângulo atravessar a textura inteira.
  const bodyUV = [];
  for (const [a, b, c, d] of quads) {
    const tri = flip ? [[a, c, b], [a, d, c]] : [[a, b, c], [a, c, d]];
    for (const t of tri) {
      tris.push(t.map(([i, k]) => [P(i, k), N(i, k)]));
      for (const [i, k] of t) bodyUV.push(i / (ns - 1), k / nr);
    }
  }
  const bodyTris = tris.length;
  // Retrovisores: caixas com normais planas (6 faces, 2 triângulos cada).
  const FACES = [[0, 1, 3, 2, [-1, 0, 0]], [4, 6, 7, 5, [1, 0, 0]], [0, 4, 5, 1, [0, -1, 0]], [2, 3, 7, 6, [0, 1, 0]], [0, 2, 6, 4, [0, 0, -1]], [1, 5, 7, 3, [0, 0, 1]]];
  for (const box of mirrors) {
    const side = Math.sign(box[2]);
    const at = (j) => [box[3 * j] * scale, box[3 * j + 1] * scale, box[3 * j + 2] * scale];
    for (const [a, b, c, d, n0] of FACES) {
      const n = [n0[0], n0[1], n0[2] * side];
      const quad = side > 0 ? [[a, b, c], [a, c, d]] : [[a, c, b], [a, d, c]];
      for (const t of quad) tris.push(t.map((j) => [at(j), n]));
    }
  }
  const mirrorEnd = tris.length;
  // Rodas: cilindros com eixo em z, encostados no chão.
  const n = MESH.wheelSeg;
  for (const { x, r, z0, z1 } of wheels) {
    const out = Math.sign(z1);
    const pt = (a, z) => [(x + r * Math.cos(a)) * scale, (r + r * Math.sin(a)) * scale, z * scale];
    const nrm = (a) => [Math.cos(a), Math.sin(a), 0];
    for (let k = 0; k < n; k++) {
      const a = (2 * Math.PI * k) / n;
      const b = (2 * Math.PI * (k + 1)) / n;
      const side = [[pt(a, z0), nrm(a)], [pt(b, z0), nrm(b)], [pt(b, z1), nrm(b)], [pt(a, z1), nrm(a)]];
      const face = out > 0 ? [[0, 1, 2], [0, 2, 3]] : [[0, 2, 1], [0, 3, 2]];
      for (const f of face) tris.push(f.map((j) => side[j]));
      const cOut = [[x * scale, r * scale, z1 * scale], [0, 0, out]];
      const cIn = [[x * scale, r * scale, z0 * scale], [0, 0, -out]];
      tris.push(out > 0 ? [cOut, [pt(a, z1), [0, 0, out]], [pt(b, z1), [0, 0, out]]] : [cOut, [pt(b, z1), [0, 0, out]], [pt(a, z1), [0, 0, out]]]);
      tris.push(out > 0 ? [cIn, [pt(b, z0), [0, 0, -out]], [pt(a, z0), [0, 0, -out]]] : [cIn, [pt(a, z0), [0, 0, -out]], [pt(b, z0), [0, 0, -out]]]);
    }
  }
  const positions = new Float32Array(tris.length * 9);
  const normals = new Float32Array(tris.length * 9);
  tris.forEach((t, i) => t.forEach(([pos, nor], j) => {
    positions.set(pos, i * 9 + j * 3);
    normals.set(nor, i * 9 + j * 3);
  }));
  const tire = new Float32Array(tris.length * 3).fill(1, mirrorEnd * 3);
  // Vidros: acima da linha de cintura, da base do para-brisa à do vidro traseiro. Nos trechos inclinados (para-brisa e
  // vidro traseiro) vai até o topo; sob o teto, só as janelas laterais, até uma faixa abaixo da linha do teto (a calha).
  // Em vez de 0/1, a folga até a borda do vidro (positiva dentro): interpolada entre os vértices, a borda sai lisa no
  // shader, sem os degraus da malha.
  const glass = new Float32Array(tris.length * 3).fill(-1);
  const top = p.topFn ?? topProfile(p);
  for (let v = 0; v < bodyTris * 3; v++) {
    const t = 0.5 - positions[3 * v] / (p.length * scale); // 0 na frente, 1 atrás
    const f = positions[3 * v + 1] / (p.height * scale);
    const belowRoof = top(t) - ROOF_RAIL - f;
    const sideWindow = Math.min(belowRoof, Math.abs(normals[3 * v + 2]) - 0.35); // virado para o lado, sob a calha
    const sloped = Math.max(p.roofFront - t, t - p.roofRear); // positivo no para-brisa e no vidro traseiro
    glass[v] = Math.min(f - p.hood - 0.03, t - p.cowl, p.deck - t, Math.max(sloped, sideWindow));
  }
  const uv = new Float32Array(tris.length * 6);
  uv.set(bodyUV);
  // bodyTris e mirrorEnd: os triângulos vêm na ordem carroceria, retrovisores, rodas (para separar materiais no GLB).
  return { positions, normals, tire, glass, uv, bodyTris, mirrorEnd, triangles: tris.length };
}

// Medidas do molde em metros, com a escala dada pelo comprimento real do carro.
export function moldDims(p, realLength) {
  const scale = realLength / p.length;
  return {
    scale,
    dims: {
      length: realLength,
      width: p.width * scale,
      height: p.height * scale,
      wheelbase: (1 - p.axleF - p.axleR) * realLength,
      wheelDiameter: 2 * p.wheel * realLength,
    },
  };
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
