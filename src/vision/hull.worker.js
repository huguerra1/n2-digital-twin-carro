// Worker do modo 360°: GrabCut de cada vista, calibração da câmera e o gêmeo 3D: molde de carro ajustado às silhuetas
// (padrão) ou escultura por silhuetas com marching cubes.
// Fica fora da thread principal para a cena 3D continuar a 60 FPS enquanto o gêmeo é montado.
// shortcut: o worker tem a própria cópia do OpenCV (+4 MB gzip na primeira vez que o modo 360° roda); unificar com a
// da thread principal se o download pesar no laboratório.
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import { loadOpenCV, carMask, refineMask, labSamples, paintPalette, paintColor, seedRandom } from './opencv.js';
import { SEARCH_BOX, makeGrid, viewMatrix, cameraCenter, carve, calibrate, occupiedBox, smoothField } from './hull.js';
import { buildMesh, moldDims } from './carmodel.js';
import { buildMold360 } from './reconstruct360.js';

const images = []; // fotos (ImageData) para a segunda passada do GrabCut, guiada pelo molde
const masks = [];
const polygons = [];
let segParams = null;
const colors = []; // amostras em Lab dos pixels de carro de cada vista, para a cor da pintura
let cal = null;
let calScore = 0;

const handlers = {
  async init() {
    await loadOpenCV();
    return {};
  },

  mask({ index, imageData, bbox, params, prior }) {
    if (index === 0) seedRandom(); // cada geração começa da mesma semente: mesmas fotos, mesmo gêmeo
    const { mask, polygon, ms } = carMask(imageData, bbox, params, prior);
    images[index] = imageData;
    masks[index] = mask;
    polygons[index] = polygon;
    segParams = params;
    colors[index] = labSamples(imageData, mask, { band: [0.45, 0.8] }); // lataria: entre os vidros e as rodas
    const copy = mask.slice();
    return { result: { index, mask: copy, polygon, ms }, transfer: [copy.buffer] };
  },

  // Uma nova sequência de fotos invalida máscaras e calibração.
  reset() {
    images.length = 0;
    masks.length = 0;
    polygons.length = 0;
    colors.length = 0;
    cal = null;
    return {};
  },

  // Cor da pintura: k-means com a lataria de todas as vistas juntas, como no modo foto.
  paint({ k }) {
    const palette = paintPalette(colors.flat(), k);
    return { result: { palette, paint: paintColor(palette) } };
  },

  build({ angles, boxes, img, focalPx, dir, length, params, recalibrate }) {
    const t0 = performance.now();
    if (params.model360 === 'molde') return mold({ angles, boxes, img, focalPx, dir, length, params, recalibrate: recalibrate || !cal, t0 });
    if (!cal || recalibrate) {
      const r = calibrate({
        angles,
        masks,
        img,
        focalPx,
        dir,
        tolerance: params.tolerance,
        iterations: params.calibIterations,
        onProgress: ({ evals, total, score }) => {
          if (evals % 10 === 0) postMessage({ event: 'progress', stage: 'calibracao', done: evals, total, score });
        },
      });
      cal = r.cal;
      calScore = r.score;
    }
    const tCal = performance.now() - t0;

    // Escultura grosseira com todas as vistas: dá o palpite do molde ou a caixa justa da escultura fina.
    const views = angles.map((a) => viewMatrix(a, cal, img));
    const coarse = makeGrid(SEARCH_BOX, 64, 42, 45);
    const coarseOcc = carve(coarse, views, masks, img, { tolerance: params.tolerance }).occ;
    const box = occupiedBox(coarse, coarseOcc, 2);
    if (!box) throw new Error('a escultura ficou vazia: as máscaras não concordam entre si');
    const N = params.resolution;
    const n = N - 4; // o marching cubes ignora as 2 camadas de borda de cada lado
    const grid = makeGrid(box, n, n, n);

    // Esculpe vista a vista, em ordem de ângulo, e manda a malha parcial em alguns pontos para a cena mostrar o bloco
    // sendo talhado. A escala e o chão vêm da escultura final, por isso são calculados antes, numa passada só.
    const order = angles.map((a, i) => i).sort((a, b) => angles[a] - angles[b]);
    const final = carve(grid, views, masks, img, { tolerance: params.tolerance }).occ;
    const frame = metricFrame(grid, final, length);
    const mc = new MarchingCubes(N, undefined, false, false, params.maxTriangles);
    mc.isolation = 0.5;
    const state = { occ: undefined, misses: undefined };
    const checkpoints = new Set([2, 3, 4, 6, 9, 12, 16, 20].map((k) => Math.min(k, order.length - 1)));
    order.forEach((vi, step) => {
      Object.assign(state, carve(grid, [views[vi]], [masks[vi]], img, { tolerance: params.tolerance, occ: state.occ, misses: state.misses }));
      if (checkpoints.has(step)) {
        const mesh = polygonize(mc, grid, state.occ, params.smoothing, frame);
        postMessage({ event: 'mesh', step: step + 1, total: order.length, ...mesh }, [mesh.positions.buffer, mesh.normals.buffer]);
      }
    });
    const mesh = polygonize(mc, grid, final, params.smoothing, frame);
    const tTotal = performance.now() - t0;

    let voxels = 0;
    for (const v of final) voxels += v;
    const result = { ...mesh, ...cameraData(angles, views, frame), calScore, dims: frame.dims, voxels, ms: { calibration: tCal, total: tTotal } };
    return { result, transfer: [mesh.positions.buffer, mesh.normals.buffer] };
  },
};

// Molde paramétrico: calibração, palpite pela escultura grosseira, ajuste às máscaras e, a cada volta, GrabCut de novo
// guiado pelo molde, recalibração e reajuste (src/vision/reconstruct360.js). Malha lisa, pintada depois pelas fotos.
// Durante o ajuste, manda o molde da vez para a cena mostrar o carro se encaixando nas silhuetas.
// Sem `recalibrate` (refazer a malha), reaproveita calibração e máscaras e não re-segmenta.
function mold({ angles, boxes, img, focalPx, dir, length, params, recalibrate, t0 }) {
  const stageText = { mascaras: 'GrabCut guiado pelo molde', calibracao: 'recalibrando a câmera', molde: 'ajustando o molde' };
  const r = buildMold360({
    angles,
    masks,
    boxes,
    img,
    focalPx,
    dir,
    tolerance: params.tolerance,
    calibIterations: params.calibIterations,
    cal: recalibrate ? undefined : cal,
    rounds: recalibrate ? params.refine360 : 0,
    resegment: (i, prior, current) => {
      const out = refineMask(images[i], prior, current, { ...segParams, refineCore: params.refineCore, refineBand: params.refineBand });
      polygons[i] = out.polygon;
      colors[i] = labSamples(images[i], out.mask, { band: [0.45, 0.8] });
      return out.mask;
    },
    onCalibration: ({ evals, total, score }) => {
      if (evals % 10 === 0) postMessage({ event: 'progress', stage: 'calibracao', done: evals, total, score });
    },
    onStage: ({ stage, round }) => postMessage({ event: 'stage', stage, round, rounds: recalibrate ? params.refine360 : 0, text: stageText[stage] }),
    onFit: ({ evals, stage, loss, params: p }) => {
      if (evals % 80) return;
      const mesh = buildMesh(p, length / p.length);
      postMessage({ event: 'fit', stage, evals, loss, ...mesh }, [mesh.positions.buffer, mesh.normals.buffer, mesh.tire.buffer, mesh.glass.buffer, mesh.uv.buffer]);
    },
  });
  cal = r.cal;
  if (r.calScore !== null) calScore = r.calScore;
  r.masks.forEach((m, i) => (masks[i] = m));
  const p = r.fit.params;
  const { scale, dims } = moldDims(p, length);
  const frame = { scale, offset: [p.x0, p.yg, p.z0], yaw: p.yaw };
  const mesh = buildMesh(p, scale);
  const views = angles.map((a) => viewMatrix(a, cal, img));
  const refined = recalibrate && params.refine360 > 0 ? masks.map((m) => m.slice()) : null;
  const result = {
    ...mesh,
    ...cameraData(angles, views, frame),
    calScore,
    dims,
    fit: { iou: r.fit.iou, evals: r.fit.evals, params: p },
    masks: refined,
    polygons: refined ? polygons.slice() : null,
    ms: { calibration: r.ms.calibration, fit: r.ms.total - r.ms.calibration, total: performance.now() - t0 },
  };
  const transfer = [mesh.positions.buffer, mesh.normals.buffer, mesh.tire.buffer, mesh.glass.buffer, mesh.uv.buffer, ...(refined ?? []).map((m) => m.buffer)];
  return { result, transfer };
}

// Câmeras em metros, no mesmo referencial da malha, para a textura projetiva e para o modo "câmera da foto".
function cameraData(angles, views, frame) {
  const toMeters = (q) => toFrame(q, frame);
  return {
    cameras: angles.map((a, i) => ({ P: metricProjection(views[i], frame), center: toMeters(cameraCenter(a, cal)) })),
    target: toMeters([cal.ax, cal.ht, cal.az]),
    cal: { ...cal, cameraHeight: (cal.hc - frame.offset[1]) * frame.scale, distance: frame.scale },
  };
}

// Ponto do referencial da calibração para o da malha: X_m = escala · Rᵀ(guinada) · (X_D − offset).
function toFrame(q, { scale, offset, yaw = 0 }) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const dx = q[0] - offset[0];
  const dz = q[2] - offset[2];
  return [(c * dx - s * dz) * scale, (q[1] - offset[1]) * scale, (s * dx + c * dz) * scale];
}

// Escala (metros por unidade D) pelo comprimento real e origem no centro do carro, no chão.
function metricFrame(grid, occ, length) {
  const b = occupiedBox(grid, occ, 0);
  const scale = length / (b.x1 - b.x0);
  const offset = [(b.x0 + b.x1) / 2, b.y0, (b.z0 + b.z1) / 2];
  return { scale, offset, dims: { length, width: (b.z1 - b.z0) * scale, height: (b.y1 - b.y0) * scale } };
}

// P em metros: X_D = R(guinada) · X_m / escala + offset, então P_m = P_D · [R/escala | offset].
function metricProjection(P, { scale, offset, yaw = 0 }) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return P.map((r) => [(c * r[0] - s * r[2]) / scale, r[1] / scale, (s * r[0] + c * r[2]) / scale, r[0] * offset[0] + r[1] * offset[1] + r[2] * offset[2] + r[3]]);
}

// Ocupação → campo suavizado → marching cubes → posições e normais em metros.
function polygonize(mc, grid, occ, smoothing, frame) {
  const N = mc.size;
  const n = grid.nx;
  const field = smoothField(Float32Array.from(occ), n, n, n, smoothing);
  mc.reset(); // zera o campo e o cache de normais; sem isso a malha seguinte herda as normais da anterior
  for (let k = 0; k < n; k++) {
    for (let j = 0; j < n; j++) {
      const src = (k * n + j) * n;
      mc.field.set(field.subarray(src, src + n), (k + 2) * N * N + (j + 2) * N + 2);
    }
  }
  mc.update();
  const count = mc.count;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const h = N / 2;
  const d = [grid.dx, grid.dy, grid.dz];
  const o = [grid.x0, grid.y0, grid.z0];
  for (let v = 0; v < count * 3; v += 3) {
    let len = 0;
    for (let a = 0; a < 3; a++) {
      // índice do campo x ↔ centro do voxel (x − 2) da grade; fx = x / h − 1 no marching cubes.
      const D = o[a] + ((mc.positionArray[v + a] + 1) * h - 2 + 0.5) * d[a];
      positions[v + a] = (D - frame.offset[a]) * frame.scale;
      normals[v + a] = mc.normalArray[v + a] / d[a];
      len += normals[v + a] ** 2;
    }
    len = Math.sqrt(len) || 1;
    for (let a = 0; a < 3; a++) normals[v + a] /= len;
  }
  return { positions, normals, triangles: count / 3 };
}

self.onmessage = async ({ data }) => {
  const { id, type, payload } = data;
  try {
    const { result = {}, transfer = [] } = (await handlers[type](payload ?? {})) ?? {};
    postMessage({ id, ok: true, result }, transfer);
  } catch (err) {
    postMessage({ id, ok: false, error: err.message ?? String(err) });
  }
};
