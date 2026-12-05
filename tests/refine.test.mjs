// GrabCut guiado pelo molde (segunda passada do 360°) numa foto sintética: carro de cor lisa com vidro escuro, sobre
// fundo com ruído. A primeira máscara perdeu o vidro e ganhou um "reflexo" no piso; a silhueta do molde está 3 px
// deslocada. A máscara refinada tem que recuperar o carro inteiro.
// Rodar: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { params } from '../src/ui.js';
import { loadOpenCV, refineMask } from '../src/vision/opencv.js';

const W = 200;
const H = 120;
const inCar = (x, y) => (x >= 40 && x < 160 && y >= 60 && y < 95) || (x >= 65 && x < 135 && y >= 35 && y < 60);
const inGlass = (x, y) => x >= 72 && x < 128 && y >= 40 && y < 58;

let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function photo() {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let rgb = [90 + 120 * rand(), 90 + 120 * rand(), 90 + 120 * rand()]; // fundo com ruído
      if (inCar(x, y)) rgb = inGlass(x, y) ? [20, 22, 28] : [200, 30, 30];
      data.set([...rgb, 255], i);
    }
  }
  return { data, width: W, height: H };
}

const truth = new Uint8Array(W * H);
const prior = new Uint8Array(W * H);
const previous = new Uint8Array(W * H);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = y * W + x;
    truth[i] = inCar(x, y) ? 1 : 0;
    prior[i] = inCar(x - 3, y + 2) ? 1 : 0;
    previous[i] = (inCar(x, y) && !inGlass(x, y)) || (y >= 95 && y < 110 && x >= 50 && x < 150) ? 255 : 0;
  }
}

const iou = (m) => {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < truth.length; i++) {
    const a = m[i] ? 1 : 0;
    inter += a & truth[i];
    union += a | truth[i];
  }
  return inter / union;
};

test('o GrabCut guiado pelo molde recupera o vidro e tira o reflexo do piso', async () => {
  await loadOpenCV();
  const p = { ...params, morphSize: params.morph360, convexTop: 0 };
  const { mask } = refineMask(photo(), prior, previous, p);
  const before = iou(previous);
  const after = iou(mask);
  assert.ok(after > 0.95, `IoU depois ${after.toFixed(3)} (antes ${before.toFixed(3)})`);
  assert.ok(after > before + 0.1, `IoU depois ${after.toFixed(3)} não melhorou o bastante sobre ${before.toFixed(3)}`);
});
