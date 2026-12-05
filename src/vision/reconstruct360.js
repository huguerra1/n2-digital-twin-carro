// Molde 360° de ponta a ponta, sem OpenCV nem DOM: roda igual no worker e no Node (tools/avaliar-360.mjs).
// O passo que precisa de OpenCV (re-segmentar uma vista guiada pelo molde) entra como função `resegment`.
import { SEARCH_BOX, makeGrid, viewMatrix, carve, calibrate } from './hull.js';
import { initFromHull, fitCar, rasterizer, shape } from './carmodel.js';

// Silhueta do molde em cada vista (0/1), para guiar a segunda passada do GrabCut e para comparar com as fotos.
export function moldSilhouettes(p, views, img) {
  const rast = rasterizer(img, 64);
  const sh = shape(p);
  return views.map((P) => {
    rast.draw(sh, P);
    const m = rast.buf.slice();
    rast.clear();
    return m;
  });
}

// Calibra (se `cal` não vier), ajusta o molde e, em `rounds` voltas, re-segmenta as fotos com o molde como guia,
// recalibra e reajusta partindo do resultado anterior.
// resegment(i, silhueta, máscaraAtual) → nova máscara (0/255) ou null para manter a atual.
// onStage({ stage, round, ... }): progresso, para a interface.
export function buildMold360({ angles, masks, boxes, img, focalPx, dir, tolerance = 2, calibIterations = 140, cal, rounds = 0, resegment, onCalibration, onFit, onStage }) {
  let calScore = null;
  const calib = (start) => {
    const r = calibrate({ angles, masks, img, focalPx, dir, tolerance, iterations: calibIterations, start, onProgress: onCalibration });
    calScore = r.score;
    return r.cal;
  };
  const t0 = performance.now();
  cal ??= calib();
  const tCal = performance.now() - t0;
  let views = angles.map((a) => viewMatrix(a, cal, img));
  const coarse = makeGrid(SEARCH_BOX, 64, 42, 45);
  const hull = initFromHull(coarse, carve(coarse, views, masks, img, { tolerance }).occ);
  if (!hull) throw new Error('a escultura ficou vazia: as máscaras não concordam entre si');
  onStage?.({ stage: 'molde', round: 0 });
  let fit = fitCar({ views, masks, boxes, img, init: hull, tolerance, onProgress: onFit });
  for (let round = 1; round <= rounds && resegment; round++) {
    onStage?.({ stage: 'mascaras', round });
    const priors = moldSilhouettes(fit.params, views, img);
    masks = masks.map((m, i) => resegment(i, priors[i], m) ?? m);
    onStage?.({ stage: 'calibracao', round });
    cal = calib(cal);
    views = angles.map((a) => viewMatrix(a, cal, img));
    onStage?.({ stage: 'molde', round });
    fit = fitCar({ views, masks, boxes, img, start: fit.params, tolerance, onProgress: onFit });
  }
  return { cal, calScore, views, masks, fit, ms: { calibration: tCal, total: performance.now() - t0 } };
}
