// Testes da escultura por silhuetas com um "carro" sintético (uma caixa) e câmera conhecida.
// Rodar: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { viewMatrix, makeGrid, carve, calibrate, SEARCH_BOX } from '../src/vision/hull.js';

const img = { width: 376, height: 250 };
const truth = { dir: 1, focalPx: 300, D: 1, ht: 0.14, hc: 0.32, du: 8, dv: 18, ax: 0.02, az: -0.01, angleOffset: 2 };
const car = { x: 0.34, y0: 0, y1: 0.3, z: 0.15 }; // meia-largura em x e z, altura de 0 a 0.3
const angles = Array.from({ length: 24 }, (_, i) => i * 15);

const corners = [];
for (const x of [-car.x, car.x]) for (const y of [car.y0, car.y1]) for (const z of [-car.z, car.z]) corners.push([x, y, z]);

// A silhueta de uma caixa é a envoltória convexa dos 8 cantos projetados.
function silhouette(P) {
  const pts = corners.map(([x, y, z]) => {
    const w = P[2][0] * x + P[2][1] * y + P[2][2] * z + P[2][3];
    return [(P[0][0] * x + P[0][1] * y + P[0][2] * z + P[0][3]) / w, (P[1][0] * x + P[1][1] * y + P[1][2] * z + P[1][3]) / w];
  });
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const crossZ = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => list.reduce((h, p) => {
    while (h.length >= 2 && crossZ(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
    h.push(p);
    return h;
  }, []);
  const lower = half(pts);
  const upper = half(pts.slice().reverse());
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  const mask = new Uint8Array(img.width * img.height);
  for (let v = 0; v < img.height; v++) {
    for (let u = 0; u < img.width; u++) {
      const inside = hull.every((a, i) => crossZ(a, hull[(i + 1) % hull.length], [u + 0.5, v + 0.5]) >= 0);
      if (inside) mask[v * img.width + u] = 255;
    }
  }
  return mask;
}

const masks = angles.map((a) => silhouette(viewMatrix(a, truth, img)));

test('com a câmera certa, nenhum voxel de dentro do carro é removido', () => {
  const grid = makeGrid(SEARCH_BOX, 50, 33, 35);
  const views = angles.map((a) => viewMatrix(a, truth, img));
  const { occ } = carve(grid, views, masks, img);
  let inside = 0;
  let kept = 0;
  let total = 0;
  for (let k = 0; k < grid.nz; k++) {
    for (let j = 0; j < grid.ny; j++) {
      for (let i = 0; i < grid.nx; i++) {
        const x = grid.x0 + (i + 0.5) * grid.dx;
        const y = grid.y0 + (j + 0.5) * grid.dy;
        const z = grid.z0 + (k + 0.5) * grid.dz;
        const o = occ[(k * grid.ny + j) * grid.nx + i];
        total += o;
        // margem de meio voxel: a borda da máscara é rasterizada
        if (Math.abs(x) < car.x - grid.dx && y > car.y0 + grid.dy && y < car.y1 - grid.dy && Math.abs(z) < car.z - grid.dz) {
          inside++;
          kept += o;
        }
      }
    }
  }
  assert.equal(kept, inside);
  const boxVoxels = (2 * car.x * (car.y1 - car.y0) * 2 * car.z) / (grid.dx * grid.dy * grid.dz);
  assert.ok(total < boxVoxels * 1.3, `volume esculpido grande demais: ${total} voxels para uma caixa de ${boxVoxels.toFixed(0)}`);
});

test('a calibração recupera a câmera a partir das silhuetas', () => {
  const { cal, score } = calibrate({ angles, masks, img, focalPx: truth.focalPx, dir: truth.dir, tolerance: 0 });
  assert.ok(score > 0.97, `cobertura ${score}`);
  assert.ok(Math.abs(cal.hc - truth.hc) < 0.08, `altura ${cal.hc} (certa: ${truth.hc})`);
  assert.ok(Math.abs(cal.du - truth.du) < 6 && Math.abs(cal.dv - truth.dv) < 10, `centro (${cal.du}, ${cal.dv})`);
});
