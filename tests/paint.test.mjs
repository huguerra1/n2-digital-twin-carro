// Testes da cor da pintura (k-means em Lab, OpenCV) com fotos sintéticas: pintura, vidro, pneu e reflexo.
// Rodar: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadOpenCV, labSamples, paintPalette, paintColor } from '../src/vision/opencv.js';

// Foto sintética W × H: cada linha y recebe a cor de rows(y); a máscara marca tudo como carro, menos onde car(i) falha.
function photo(W, H, rows, car = () => true) {
  const data = new Uint8ClampedArray(W * H * 4);
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    data.set([...rows(Math.floor(i / W), i % W), 255], 4 * i);
    if (car(i)) mask[i] = 255;
  }
  return { image: { data, width: W, height: H }, mask };
}

const near = (rgb, want, tol = 6) => rgb.every((v, c) => Math.abs(v - want[c]) <= tol);

test('o k-means separa a pintura do vidro e do reflexo: o maior grupo é a pintura', async () => {
  await loadOpenCV();
  const paint = [240, 190, 40];
  const { image, mask } = photo(100, 60, (y) => (y < 15 ? [20, 25, 30] : y < 21 ? [250, 250, 250] : paint)); // 25% vidro, 10% reflexo
  const [first] = paintPalette(labSamples(image, mask), 4);
  assert.ok(near(first.rgb, paint), `pintura ${first.rgb} (certa: ${paint})`);
});

test('só os pixels dentro da máscara entram na cor da pintura', async () => {
  await loadOpenCV();
  // só a faixa da esquerda é carro (azul); o resto, maior, é o chão (cinza)
  const { image, mask } = photo(40, 40, (y, x) => (x < 10 ? [30, 80, 200] : [128, 128, 128]), (i) => i % 40 < 10);
  const [first] = paintPalette(labSamples(image, mask), 4);
  assert.ok(first.share > 0.99 && first.rgb[2] > 180, `pintura ${first.rgb} (${(first.share * 100).toFixed(0)}% dos pixels)`);
});

test('no 360°, a cor sai da lataria: o vidro em cima e o pneu embaixo ficam fora, mesmo sendo a maioria', async () => {
  await loadOpenCV();
  const paint = [240, 190, 40];
  // de cima para baixo: 40% vidro, 40% pintura, 20% pneu e sombra; escuro é 60% do carro, como nas fotos do salão
  const { image, mask } = photo(100, 100, (y) => (y < 40 ? [20, 25, 30] : y < 80 ? paint : [15, 15, 15]));
  const rgb = paintColor(paintPalette(labSamples(image, mask, { band: [0.45, 0.8] }), 4));
  assert.ok(near(rgb, paint), `pintura ${rgb} (certa: ${paint})`);
});

test('na paleta vale o grupo com mais cor; se nenhum tem cor, vale o maior', () => {
  // lab em 8 bits do OpenCV: [L, a + 128, b + 128]
  const red = { rgb: [170, 30, 30], lab: [95, 180, 160], share: 0.2 };
  const palette = [
    { rgb: [25, 25, 28], lab: [25, 128, 126], share: 0.45 }, // sombra e pneu
    { rgb: [150, 110, 110], lab: [125, 145, 138], share: 0.25 }, // reflexo rosado
    red,
    { rgb: [255, 0, 200], lab: [140, 210, 100], share: 0.1 }, // pouco pixel: fica fora
  ];
  assert.deepEqual(paintColor(palette), red.rgb);
  const white = { rgb: [235, 235, 235], lab: [235, 128, 129], share: 0.5 };
  assert.deepEqual(paintColor([white, { rgb: [120, 120, 125], lab: [128, 129, 126], share: 0.3 }, { rgb: [15, 15, 15], lab: [10, 128, 128], share: 0.2 }]), white.rgb);
});
