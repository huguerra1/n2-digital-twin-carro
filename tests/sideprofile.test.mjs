// Perfil lateral do modo foto: um hatch desenhado à mão, virado para a esquerda e espelhado.
// Rodar: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { sideProfile, groundWheels } from '../src/vision/sideprofile.js';

// Chão em y = 100, carro de x = 0 a 200 com a frente à esquerda: capô baixo até x = 50, para-brisa até x = 80, teto
// até x = 170 e tampa traseira quase reta.
const polygon = [[0, 62], [50, 54], [80, 10], [170, 10], [198, 24], [200, 88], [0, 88]];
const rect = { x: 0, y: 10, width: 200, height: 90 };
const wheels = [{ x: 40, y: 85, r: 15 }, { x: 166, y: 85, r: 15 }];
const mirror = (pts) => pts.map(([x, y]) => [200 - x, y]);

test('acha a frente do lado do capô e as quinas do perfil', () => {
  const p = sideProfile(polygon, rect, wheels);
  assert.equal(p.front, 'left');
  assert.ok(Math.abs(p.params.cowl - 0.25) < 0.05, `base do para-brisa ${p.params.cowl}`);
  assert.ok(Math.abs(p.params.roofFront - 0.4) < 0.05, `início do teto ${p.params.roofFront}`);
  assert.ok(Math.abs(p.params.roofRear - 0.85) < 0.05, `fim do teto ${p.params.roofRear}`);
  assert.ok(p.params.nose < p.params.tail, 'frente mais baixa que a traseira');
  assert.ok(Math.abs(p.params.axleF - 0.2) < 0.01 && Math.abs(p.params.axleR - 0.17) < 0.01, `eixos ${p.params.axleF} ${p.params.axleR}`);
  assert.ok(Math.abs(p.top(0.6) - 1) < 0.03, `teto ${p.top(0.6)}`);
});

test('com a foto espelhada, a frente passa para a direita e o perfil canônico é o mesmo', () => {
  const a = sideProfile(polygon, rect, wheels);
  const b = sideProfile(mirror(polygon), rect, wheels.map((w) => ({ ...w, x: 200 - w.x })));
  assert.equal(b.front, 'right');
  for (const k of ['cowl', 'roofFront', 'roofRear', 'deck', 'axleF', 'axleR']) assert.ok(Math.abs(a.params[k] - b.params[k]) < 0.02, `${k}: ${a.params[k]} × ${b.params[k]}`);
  for (const s of [0.1, 0.3, 0.5, 0.9]) assert.ok(Math.abs(a.top(s) - b.top(s)) < 0.02, `topo em ${s}`);
});

test('roda do Hough fora do pneu vai para onde a silhueta toca o chão; sem contato claro, fica', () => {
  // Base com dois pneus encostando no chão (y = 100) em x ≈ 40 e x ≈ 166, e soleira a y = 88 entre eles.
  const withTires = [[0, 62], [50, 54], [80, 10], [170, 10], [198, 24], [200, 88], [178, 88], [172, 100], [160, 100], [154, 88], [52, 88], [46, 100], [34, 100], [28, 88], [0, 88]];
  const wrong = [{ x: 70, y: 80, r: 15, source: 'Hough' }, { x: 166, y: 85, r: 15, source: 'Hough' }];
  const [a, b] = groundWheels(withTires, rect, wrong);
  assert.ok(Math.abs(a.x - 40) < 3, `roda dianteira em ${a.x}`);
  assert.equal(b.x, 166);
  // Sombra na máscara: a base toda no chão. Nada muda.
  const flat = [[0, 62], [50, 54], [80, 10], [170, 10], [198, 24], [200, 100], [0, 100]];
  assert.deepEqual(groundWheels(flat, rect, wrong), wrong);
});
