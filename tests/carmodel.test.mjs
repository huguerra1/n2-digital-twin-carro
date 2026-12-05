// Testes do molde paramétrico com um carro sintético (o próprio molde, com medidas conhecidas) e câmera conhecida.
// Rodar: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { viewMatrix, makeGrid, carve, maskBox, SEARCH_BOX } from '../src/vision/hull.js';
import { initFromHull, fitCar, rasterizer, shape, buildMesh, decode, encode } from '../src/vision/carmodel.js';

const img = { width: 376, height: 250 };
const cal = { dir: 1, focalPx: 300, D: 1, ht: 0.14, hc: 0.3, du: 8, dv: 15, ax: 0.02, az: 0, angleOffset: 0 };
const views = Array.from({ length: 24 }, (_, i) => viewMatrix(i * 15, cal, img));
// Um compacto com o pneu bem visível: soleira a 15% da altura e sem sombra embaixo.
const truth = decode(encode({
  x0: 0.02, z0: -0.01, yaw: 0.05, yg: 0, length: 0.8, width: 0.38, roof: 0.36, clearance: 0.15, nose: 0.5, hood: 0.6,
  cowl: 0.12, roofFront: 0.5, roofRear: 0.88, roofDrop: 0.95, deck: 0.95, tail: 0.65, plan: 6, tumble: 0.82, round: 4,
  wheel: 0.075, axleF: 0.17, axleR: 0.17, skirt: 0, mirror: 0.06,
}));

const rast = rasterizer(img, 64);
function silhouettes(p, { wheels = true } = {}) {
  const sh = shape(p);
  const part = wheels ? sh : { ...sh, wheels: [] };
  return views.map((P) => {
    rast.draw(part, P);
    const mask = rast.buf.map((v) => v * 255);
    rast.clear();
    return mask;
  });
}

// Mesmo caminho do worker: palpite pela escultura grosseira, depois o ajuste.
function fit(masks, boxes) {
  const coarse = makeGrid(SEARCH_BOX, 64, 42, 45);
  const hull = initFromHull(coarse, carve(coarse, views, masks, img, { tolerance: 2 }).occ);
  return fitCar({ views, masks, boxes, img, init: hull, tolerance: 2 });
}

const rel = (a, b) => Math.abs(a - b) / b;

test('o ajuste recupera as medidas do carro a partir das silhuetas', () => {
  const masks = silhouettes(truth);
  const { params: p, iou } = fit(masks, masks.map((m) => maskBox(m, img.width, img.height)));
  assert.ok(iou > 0.95, `sobreposição ${iou}`);
  for (const k of ['length', 'width', 'height']) assert.ok(rel(p[k], truth[k]) < 0.05, `${k} ${p[k]} (certo: ${truth[k]})`);
  const wheelbase = (q) => 1 - q.axleF - q.axleR;
  assert.ok(rel(wheelbase(p), wheelbase(truth)) < 0.1, `entre-eixos ${wheelbase(p)} (certo: ${wheelbase(truth)})`);
});

test('com o pneu fora da máscara, a base da caixa da IA põe o chão onde o pneu toca', () => {
  // Como o GrabCut no Opel Agila: a máscara para na soleira, mas a caixa do carro vai até o chão.
  const body = silhouettes(truth, { wheels: false });
  const boxes = silhouettes(truth).map((m) => maskBox(m, img.width, img.height));
  const { params: p } = fit(body, boxes);
  const sill = truth.clearance * truth.height;
  assert.ok(Math.abs(p.yg - truth.yg) < 0.3 * sill, `chão ${p.yg} (certo: ${truth.yg}; a soleira fica a ${sill})`);
});

test('a malha do molde marca só os vértices das rodas como pneu', () => {
  const scale = 5;
  const { positions, tire } = buildMesh(truth, scale);
  assert.equal(tire.length, positions.length / 3);
  const top = 2 * truth.wheel * truth.length * scale; // topo da roda, em metros
  let wheels = 0;
  for (let v = 0; v < tire.length; v++) {
    if (!tire[v]) continue;
    wheels++;
    assert.ok(positions[3 * v + 1] <= top + 1e-6, `vértice de pneu a ${positions[3 * v + 1]} m, acima da roda (${top} m)`);
  }
  assert.ok(wheels > 0 && wheels < tire.length, `${wheels} de ${tire.length} vértices marcados como pneu`);
});

test('a malha do molde marca para-brisa e janelas como vidro, mas não teto, capô e porta', () => {
  const scale = 5;
  const { positions, tire, glass } = buildMesh(truth, scale);
  const L = truth.length * scale;
  const H = truth.height * scale;
  const side = (truth.width * scale) / 2;
  // Vértice da carroceria mais perto do ponto (t: 0 na frente, 1 atrás; y: fração da altura; z em metros).
  const at = (t, y, z) => {
    const q = [(0.5 - t) * L, y * H, z];
    let best = -1;
    let d = Infinity;
    for (let v = 0; v < glass.length; v++) {
      if (tire[v]) continue;
      const dv = (positions[3 * v] - q[0]) ** 2 + (positions[3 * v + 1] - q[1]) ** 2 + (positions[3 * v + 2] - q[2]) ** 2;
      if (dv < d) [best, d] = [v, dv];
    }
    return glass[best] > 0; // positivo dentro do vidro
  };
  const mid = (a, b) => (a + b) / 2;
  assert.equal(at(mid(truth.cowl, truth.roofFront), mid(truth.hood, 1), 0), true, 'para-brisa');
  assert.equal(at(0.5, mid(truth.hood, 1), side), true, 'janela lateral');
  assert.equal(at(mid(truth.roofFront, truth.roofRear), 1, 0), false, 'teto');
  assert.equal(at(0.6, 0.97, 0.5 * side), false, 'canto arredondado do teto');
  assert.equal(at(truth.cowl / 2, mid(truth.nose, truth.hood), 0), false, 'capô');
  assert.equal(at(0.5, mid(truth.clearance, truth.hood), side), false, 'porta');
});
