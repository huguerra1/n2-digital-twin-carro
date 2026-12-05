// Escultura por silhuetas (visual hull) para fotos de mesa giratória. JS puro: roda no worker e no node (testes).
//
// Referencial do carro: x para a frente, y para cima (y = 0 no chão), z para o lado. A câmera fica parada no tripé e o
// carro gira; no referencial do carro é a câmera que dá a volta no eixo da plataforma (ax, az), a uma distância D e a
// uma altura hc, olhando para o eixo na altura ht. A escala é livre (D = 1); vira metros no fim, pelo comprimento real.

const DEG = Math.PI / 180;

// Caixa onde o carro com certeza está, em unidades de D (a câmera fica a 1 do eixo).
export const SEARCH_BOX = { x0: -0.5, x1: 0.5, y0: -0.1, y1: 0.55, z0: -0.35, z1: 0.35 };

export function makeGrid(box, nx, ny, nz) {
  return { ...box, nx, ny, nz, dx: (box.x1 - box.x0) / nx, dy: (box.y1 - box.y0) / ny, dz: (box.z1 - box.z0) / nz };
}

export function cameraCenter(angleDeg, cal) {
  const phi = -cal.dir * (angleDeg + cal.angleOffset) * DEG;
  return [cal.ax + cal.D * Math.cos(phi), cal.hc, cal.az + cal.D * Math.sin(phi)];
}

// Matriz de projeção 3×4 da vista: [u·w, v·w, w] = P·[X, 1], com u e v em pixels (v para baixo).
export function viewMatrix(angleDeg, cal, img) {
  const C = cameraCenter(angleDeg, cal);
  const f = normalize([cal.ax - C[0], cal.ht - C[1], cal.az - C[2]]);
  const r = normalize(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  const F = cal.focalPx;
  const cx = img.width / 2 + cal.du;
  const cy = img.height / 2 + cal.dv;
  const rows = [r.map((ri, i) => F * ri + cx * f[i]), u.map((ui, i) => -F * ui + cy * f[i]), f];
  return rows.map((row) => [...row, -(row[0] * C[0] + row[1] * C[1] + row[2] * C[2])]);
}

// Tira da grade os voxels que caem fora da máscara em mais de `tolerance` vistas.
// occ (0/1) e misses (contagem por voxel) podem vir de uma chamada anterior para esculpir vista a vista.
export function carve(grid, views, masks, img, { tolerance = 0, occ, misses } = {}) {
  const { nx, ny, nz } = grid;
  const W = img.width;
  const H = img.height;
  occ ??= new Uint8Array(nx * ny * nz).fill(1);
  misses ??= new Uint8Array(nx * ny * nz);
  views.forEach((P, vi) => {
    const mask = masks[vi];
    for (let k = 0; k < nz; k++) {
      const z = grid.z0 + (k + 0.5) * grid.dz;
      for (let j = 0; j < ny; j++) {
        const y = grid.y0 + (j + 0.5) * grid.dy;
        const a0 = P[0][1] * y + P[0][2] * z + P[0][3];
        const a1 = P[1][1] * y + P[1][2] * z + P[1][3];
        const a2 = P[2][1] * y + P[2][2] * z + P[2][3];
        let idx = (k * ny + j) * nx;
        for (let i = 0; i < nx; i++, idx++) {
          if (!occ[idx]) continue;
          const x = grid.x0 + (i + 0.5) * grid.dx;
          const w = P[2][0] * x + a2;
          const u = Math.floor((P[0][0] * x + a0) / w);
          const v = Math.floor((P[1][0] * x + a1) / w);
          const inside = w > 0 && u >= 0 && v >= 0 && u < W && v < H && mask[v * W + u];
          if (!inside && ++misses[idx] > tolerance) occ[idx] = 0;
        }
      }
    }
  });
  return { occ, misses };
}

// Fração da máscara de cada vista coberta pela projeção do volume. Com a câmera certa, fica perto de 1.
export function coverage(grid, occ, views, masks, img) {
  const { nx, ny, nz } = grid;
  const W = img.width;
  const H = img.height;
  const foot = new Uint8Array(W * H);
  const half = 0.6 * Math.max(grid.dx, grid.dy, grid.dz);
  return views.map((P, vi) => {
    foot.fill(0);
    const scale = Math.hypot(P[0][0], P[0][1], P[0][2]) * half;
    for (let k = 0; k < nz; k++) {
      const z = grid.z0 + (k + 0.5) * grid.dz;
      for (let j = 0; j < ny; j++) {
        const y = grid.y0 + (j + 0.5) * grid.dy;
        let idx = (k * ny + j) * nx;
        for (let i = 0; i < nx; i++, idx++) {
          if (!occ[idx]) continue;
          const x = grid.x0 + (i + 0.5) * grid.dx;
          const w = P[2][0] * x + P[2][1] * y + P[2][2] * z + P[2][3];
          const u = (P[0][0] * x + P[0][1] * y + P[0][2] * z + P[0][3]) / w;
          const v = (P[1][0] * x + P[1][1] * y + P[1][2] * z + P[1][3]) / w;
          const r = scale / w;
          const u0 = Math.max(0, Math.floor(u - r));
          const u1 = Math.min(W - 1, Math.floor(u + r));
          const v1 = Math.min(H - 1, Math.floor(v + r));
          for (let yy = Math.max(0, Math.floor(v - r)); yy <= v1; yy++) foot.fill(1, yy * W + u0, yy * W + u1 + 1);
        }
      }
    }
    const mask = masks[vi];
    let inMask = 0;
    let hit = 0;
    for (let p = 0; p < mask.length; p++) {
      if (mask[p]) {
        inMask++;
        hit += foot[p];
      }
    }
    return inMask ? hit / inMask : 0;
  });
}

// Caixa (em pixels) do que está marcado na máscara: [x, y, largura, altura].
export function maskBox(mask, W, H) {
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!mask[y * W + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
}

// Acha a câmera (altura, desvio do centro da imagem, posição do eixo e erro de ângulo) que deixa as silhuetas
// coerentes entre si: Nelder–Mead maximizando a cobertura média de uma escultura grosseira.
// `angles`: ângulo de cada vista; `focalPx` e `dir` vêm do dataset. `start`: calibração anterior para refinar (com as
// máscaras da segunda passada), em vez de partir do palpite genérico.
export function calibrate({ angles, masks, img, focalPx, dir, tolerance = 2, iterations = 140, start, onProgress }) {
  const pick = angles.length > 12 ? angles.map((a, i) => i).filter((i) => i % 2 === 0) : angles.map((a, i) => i);
  const subMasks = pick.map((i) => masks[i]);
  const grid = makeGrid(SEARCH_BOX, 40, 26, 28);
  const tol = Math.round((tolerance * pick.length) / angles.length); // mesma fração de vistas discordantes
  const boxes = pick.map((i) => maskBox(masks[i], img.width, img.height)).filter(Boolean);
  const du0 = boxes.reduce((s, b) => s + b[0] + b[2] / 2, 0) / boxes.length - img.width / 2;
  const dv0 = boxes.reduce((s, b) => s + b[1] + b[3] / 2, 0) / boxes.length - img.height / 2;
  const toCal = (x) => ({ dir, focalPx, D: 1, ht: 0.14, hc: x[0], du: x[1], dv: x[2], ax: x[3], az: x[4], angleOffset: x[5] });
  let evals = 0;
  const objective = (x) => {
    if (x[0] < 0.02 || x[0] > 0.9 || Math.abs(x[3]) > 0.15 || Math.abs(x[4]) > 0.15) return 1; // fora do plausível
    const cal = toCal(x);
    const views = pick.map((i) => viewMatrix(angles[i], cal, img));
    const { occ } = carve(grid, views, subMasks, img, { tolerance: tol });
    const cov = coverage(grid, occ, views, subMasks, img);
    const score = cov.reduce((a, b) => a + b, 0) / cov.length;
    evals++;
    onProgress?.({ evals, total: iterations * 2, score });
    return -score;
  };
  const steps = [0.1, 10, 10, 0.03, 0.03, 3];
  if (start) {
    const best = nelderMead(objective, [start.hc, start.du, start.dv, start.ax, start.az, start.angleOffset], steps.map((s) => s / 3), { iterations: Math.round(iterations / 2) });
    return { cal: toCal(best.x), score: -best.value, evals };
  }
  let best = nelderMead(objective, [0.3, du0, dv0, 0, 0, 0], steps, { iterations });
  // Recomeçar do melhor ponto com um simplex novo tira o Nelder–Mead de vales rasos.
  best = nelderMead(objective, best.x, steps.map((s) => s / 3), { iterations: Math.round(iterations / 2) });
  return { cal: toCal(best.x), score: -best.value, evals };
}

// Nelder–Mead (minimiza f). x0: ponto inicial; steps: tamanho inicial do simplex em cada eixo.
export function nelderMead(f, x0, steps, { iterations = 200, tol = 1e-5 } = {}) {
  const n = x0.length;
  let simplex = [x0.slice(), ...steps.map((s, i) => x0.map((v, d) => (d === i ? v + s : v)))];
  let values = simplex.map(f);
  for (let it = 0; it < iterations; it++) {
    const order = values.map((v, i) => i).sort((a, b) => values[a] - values[b]);
    simplex = order.map((i) => simplex[i]);
    values = order.map((i) => values[i]);
    if (Math.abs(values[n] - values[0]) < tol) break;
    const centroid = new Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let d = 0; d < n; d++) centroid[d] += simplex[i][d] / n;
    const along = (t) => centroid.map((c, d) => c + t * (simplex[n][d] - c));
    const xr = along(-1);
    const fr = f(xr);
    if (fr < values[0]) {
      const xe = along(-2);
      const fe = f(xe);
      [simplex[n], values[n]] = fe < fr ? [xe, fe] : [xr, fr];
    } else if (fr < values[n - 1]) {
      [simplex[n], values[n]] = [xr, fr];
    } else {
      const xc = along(fr < values[n] ? -0.5 : 0.5);
      const fc = f(xc);
      if (fc < Math.min(fr, values[n])) {
        [simplex[n], values[n]] = [xc, fc];
      } else {
        for (let i = 1; i <= n; i++) {
          simplex[i] = simplex[i].map((v, d) => simplex[0][d] + 0.5 * (v - simplex[0][d]));
          values[i] = f(simplex[i]);
        }
      }
    }
  }
  const best = values.indexOf(Math.min(...values));
  return { x: simplex[best], value: values[best] };
}

// Caixa justa do que sobrou na grade, com `margin` voxels de folga.
export function occupiedBox(grid, occ, margin = 2) {
  const { nx, ny, nz } = grid;
  let [i0, j0, k0, i1, j1, k1] = [nx, ny, nz, -1, -1, -1];
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (!occ[(k * ny + j) * nx + i]) continue;
        i0 = Math.min(i0, i);
        i1 = Math.max(i1, i);
        j0 = Math.min(j0, j);
        j1 = Math.max(j1, j);
        k0 = Math.min(k0, k);
        k1 = Math.max(k1, k);
      }
    }
  }
  if (i1 < 0) return null;
  return {
    x0: grid.x0 + (i0 - margin) * grid.dx,
    x1: grid.x0 + (i1 + 1 + margin) * grid.dx,
    y0: grid.y0 + (j0 - margin) * grid.dy,
    y1: grid.y0 + (j1 + 1 + margin) * grid.dy,
    z0: grid.z0 + (k0 - margin) * grid.dz,
    z1: grid.z0 + (k1 + 1 + margin) * grid.dz,
  };
}

// Média móvel 3D [1 2 1]/4 em cada eixo, `passes` vezes: suaviza a escada dos voxels antes do marching cubes.
export function smoothField(field, nx, ny, nz, passes) {
  let a = field;
  let b = new Float32Array(a.length);
  const strides = [1, nx, nx * ny];
  const sizes = [nx, ny, nz];
  for (let p = 0; p < passes; p++) {
    for (let axis = 0; axis < 3; axis++) {
      const s = strides[axis];
      const n = sizes[axis];
      for (let idx = 0; idx < a.length; idx++) {
        const c = Math.floor(idx / s) % n;
        const prev = c > 0 ? a[idx - s] : 0;
        const next = c < n - 1 ? a[idx + s] : 0;
        b[idx] = 0.25 * prev + 0.5 * a[idx] + 0.25 * next;
      }
      [a, b] = [b, a];
    }
  }
  return a;
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a) {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}
