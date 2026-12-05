// Perfil lateral do carro a partir do contorno da foto (modo foto). JS puro, testado no Node.
//
// Mede o topo e a base da silhueta em `n` colunas, decide de que lado está a frente e acha as quinas do perfil (base do
// para-brisa, teto, base do vidro traseiro). Tudo vira um perfil com s = 0 na frente e s = 1 atrás, em fração da altura
// do carro (0 no chão), para o molde de carmodel.js usar no lugar do perfil paramétrico.

// Topo e base (em px, y para baixo) da silhueta na coluna x; null se a coluna não cruza o polígono.
function column(polygon, x) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if ((a[0] <= x && b[0] > x) || (b[0] <= x && a[0] > x)) {
      const y = a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
  }
  return lo === Infinity ? null : [lo, hi];
}

// Preenche os NaN por interpolação linear entre os vizinhos válidos (constante nas pontas).
function fillGaps(v) {
  const out = Float64Array.from(v);
  const valid = [];
  out.forEach((y, i) => Number.isFinite(y) && valid.push(i));
  if (!valid.length) return out.fill(0);
  for (let i = 0; i < out.length; i++) {
    if (Number.isFinite(out[i])) continue;
    const r = valid.find((j) => j > i);
    const l = valid.findLast((j) => j < i);
    if (l === undefined) out[i] = out[r];
    else if (r === undefined) out[i] = out[l];
    else out[i] = out[l] + ((out[r] - out[l]) * (i - l)) / (r - l);
  }
  return out;
}

function smooth(v, passes = 2) {
  let a = Float64Array.from(v);
  for (let p = 0; p < passes; p++) {
    const b = Float64Array.from(a);
    for (let i = 1; i < a.length - 1; i++) b[i] = 0.25 * a[i - 1] + 0.5 * a[i] + 0.25 * a[i + 1];
    a = b;
  }
  return a;
}

// Função s → valor por interpolação linear das amostras (amostra k no centro da coluna, s = (k + 0.5) / n).
function sampler(v) {
  const n = v.length;
  return (s) => {
    const t = Math.min(n - 1, Math.max(0, s * n - 0.5));
    const i = Math.min(n - 2, Math.floor(t));
    return v[i] + (v[i + 1] - v[i]) * (t - i);
  };
}

// Quina convexa (maior curvatura positiva) do perfil entre s0 e s1; null se o trecho é reto.
function knee(top, s0, s1) {
  const n = top.length;
  const i0 = Math.max(1, Math.ceil(s0 * n));
  const i1 = Math.min(n - 2, Math.floor(s1 * n));
  let best = null;
  let bestK = 0.004;
  for (let i = i0; i <= i1; i++) {
    const k = top[i - 1] - 2 * top[i] + top[i + 1];
    if (k > bestK) [best, bestK] = [i, k];
  }
  return best === null ? null : (best + 0.5) / n;
}

// Confere as rodas do Hough com a silhueta: cada pneu toca o chão, então a base do contorno encosta no fundo do retângulo
// em dois trechos, um em cada metade do carro. Roda cujo centro cai longe do trecho dela (Hough pegou outro círculo) vai
// para o meio do trecho, apoiada no chão. Devolve novas rodas, na mesma ordem.
export function groundWheels(polygon, rect, wheels, n = 128) {
  const ground = rect.y + rect.height;
  const touch = [];
  for (let k = 0; k < n; k++) {
    const c = column(polygon, rect.x + ((k + 0.5) / n) * rect.width);
    touch.push(c && ground - c[1] < 0.04 * rect.height);
  }
  const runs = [];
  for (let k = 0; k < n; ) {
    if (!touch[k]) {
      k++;
      continue;
    }
    let j = k;
    while (j < n && touch[j]) j++;
    runs.push({ a: k, b: j, mid: rect.x + (((k + j) / 2) / n) * rect.width });
    k = j;
  }
  // Só vale trecho com largura de pneu (a corda do pneu perto do chão tem ~1,3 raio). Se a sombra entrou na máscara,
  // a base inteira encosta no chão e o contorno não diz nada: fica o Hough.
  const half = rect.x + rect.width / 2;
  const px = rect.width / n;
  return wheels.map((w) => {
    const fits = runs.filter((r) => (r.mid < half) === (w.x < half) && (r.b - r.a) * px > 0.5 * w.r && (r.b - r.a) * px < 2.6 * w.r);
    if (fits.length !== 1 || Math.abs(w.x - fits[0].mid) < 0.6 * w.r) return w;
    return { ...w, x: fits[0].mid, y: ground - w.r, source: `${w.source} → contato com o chão` };
  });
}

// polygon: contorno [[x, y], ...] em px; rect: { x, y, width, height }; wheels: [{ x, y, r }] em px.
// Devolve { front: 'left' | 'right', score, top, bottom (funções de s), params (perfil do molde em s) }.
export function sideProfile(polygon, rect, wheels, n = 64) {
  const ground = rect.y + rect.height;
  const topPx = new Float64Array(n);
  const botPx = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const c = column(polygon, rect.x + ((k + 0.5) / n) * rect.width);
    topPx[k] = c ? (ground - c[0]) / rect.height : NaN;
    botPx[k] = c ? (ground - c[1]) / rect.height : NaN;
  }
  // A base de interesse é a soleira e os para-choques: nas colunas das rodas a silhueta vai até o chão.
  for (const w of wheels) {
    for (let k = 0; k < n; k++) {
      const x = rect.x + ((k + 0.5) / n) * rect.width;
      if (Math.abs(x - w.x) < 1.15 * w.r) botPx[k] = NaN;
    }
  }
  const topImg = smooth(fillGaps(topPx), 4); // o contorno simplificado tem degraus no teto
  // A sombra sob a soleira costuma entrar na máscara e puxaria a lataria até o chão: a soleira fica no mínimo a 0,65
  // raio de roda do chão (altura típica de soleira).
  const rFrac = wheels.reduce((s, w) => s + w.r, 0) / wheels.length / rect.height;
  const botImg = smooth(fillGaps(botPx).map((v) => Math.max(0.65 * rFrac, v)));

  // Frente: a ponta mais baixa (capô contra porta-malas ou tampa traseira), o teto puxado para trás e o balanço
  // dianteiro mais longo que o traseiro. score > 0: frente à esquerda da foto.
  const mean = (v, a, b) => {
    let s = 0;
    for (let k = Math.floor(a * n); k < Math.ceil(b * n); k++) s += v[k];
    return s / (Math.ceil(b * n) - Math.floor(a * n));
  };
  const peak = Math.max(...topImg);
  let cs = 0;
  let cn = 0;
  topImg.forEach((v, k) => {
    if (v >= 0.93 * peak) {
      cs += (k + 0.5) / n;
      cn++;
    }
  });
  const [wl, wr] = [...wheels].sort((a, b) => a.x - b.x);
  const ohL = (wl.x - rect.x) / rect.width;
  const ohR = (rect.x + rect.width - wr.x) / rect.width;
  const score = mean(topImg, 0.85, 1) - mean(topImg, 0, 0.15) + 0.8 * (cs / cn - 0.5) + 0.5 * (ohL - ohR);
  const front = score > 0 ? 'left' : 'right';

  // Perfil canônico: s = 0 na frente.
  const canon = (v) => (front === 'left' ? Float64Array.from(v) : Float64Array.from(v).reverse());
  const top = canon(topImg);
  const bottom = canon(botImg);
  const topAt = sampler(top);
  let roofFront = 1;
  let roofRear = 0;
  top.forEach((v, k) => {
    if (v >= 0.95 * peak) {
      roofFront = Math.min(roofFront, (k + 0.5) / n);
      roofRear = Math.max(roofRear, (k + 0.5) / n);
    }
  });
  const cowl = knee(top, 0.04, roofFront - 0.03) ?? Math.max(0.05, roofFront - 0.2);
  const deck = knee(top, roofRear + 0.03, 0.97) ?? Math.min(0.99, roofRear + 0.08);
  const axle = (w) => (front === 'left' ? (w.x - rect.x) / rect.width : (rect.x + rect.width - w.x) / rect.width);
  const [wf, wb] = front === 'left' ? [wl, wr] : [wr, wl];
  return {
    front,
    score,
    top: topAt,
    bottom: sampler(bottom),
    params: {
      nose: topAt(0.03),
      hood: topAt(cowl),
      cowl,
      roofFront,
      roofRear,
      roofDrop: topAt(roofRear) / peak,
      deck,
      tail: topAt(0.97),
      clearance: Math.min(...bottom),
      axleF: axle(wf),
      axleR: 1 - axle(wb),
      wheel: (wl.r + wr.r) / (2 * rect.width),
    },
  };
}
