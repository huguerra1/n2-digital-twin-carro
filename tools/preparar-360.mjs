// Prepara as fotos 360° do EPFL Multi-View Car Dataset para o modo 360 do app (roda uma vez, sem dependências).
// Uso: node tools/preparar-360.mjs <pasta tripod-seq do dataset> [vistas=24]
// Para cada carro escolhido, copia N fotos espaçadas por igual na volta e grava vistas.json com o ângulo de cada uma,
// a distância focal em pixels (lida do EXIF) e a caixa do carro anotada no dataset (usada só se o COCO-SSD falhar).
import fs from 'node:fs';
import path from 'node:path';

const CARROS = [
  { seq: 6, nome: 'Tata Nano (amarelo)', comprimento: 3.1, real: [3.099, 1.495, 1.652, 2.23] },
  { seq: 2, nome: 'Ford Focus CC (vermelho)', comprimento: 4.51, real: [4.509, 1.834, 1.448, 2.64] },
  { seq: 11, nome: 'Opel Agila (amarelo)', comprimento: 3.74, real: [3.74, 1.68, 1.59, 2.36] },
  { seq: 8, nome: 'Renault Laguna Grandtour (azul)', comprimento: 4.8, real: [4.803, 1.811, 1.445, 2.756] },
];
// real: comprimento, largura (sem retrovisores), altura e entre-eixos de fábrica, em metros. Só para avaliar o gêmeo
// (tools/avaliar-360.mjs); o app usa apenas o comprimento, para a escala.
const LARGURA_SENSOR_MM = 23.7; // Nikon D70

const [src, nArg] = process.argv.slice(2);
if (!src) {
  console.error('Uso: node tools/preparar-360.mjs <pasta tripod-seq> [vistas]');
  process.exit(1);
}
const N = Number(nArg ?? 24);
const out = path.resolve('public/assets/360');

// tripod-seq.txt: linha 2 = nº de fotos, 5 = foto que fecha a volta, 6 = foto de frente, 7 = sentido do giro.
const info = fs.readFileSync(path.join(src, 'tripod-seq.txt'), 'utf8').split('\n');
const nums = (line) => line.trim().split(/\s+/).map(Number);
const [fimVolta, frente, sentido] = [nums(info[4]), nums(info[5]), nums(info[6])];
const tempos = fs.readFileSync(path.join(src, 'times.txt'), 'utf8').trim().split('\n').map(nums);

// O EXIF só tem segundos inteiros: fotos no mesmo segundo são espalhadas por igual dentro dele.
function espalharSegundos(t) {
  const r = t.slice();
  for (let i = 0; i < r.length; ) {
    let j = i;
    while (j < r.length && t[j] === t[i]) j++;
    for (let k = i; k < j; k++) r[k] = t[i] + (k - i + 0.5) / (j - i);
    i = j;
  }
  return r;
}

// Lê FocalLength (tag 0x920A) do sub-IFD EXIF de um JPEG.
function focalMm(file) {
  const b = fs.readFileSync(file);
  const app1 = b.indexOf(Buffer.from('Exif\0\0'));
  if (app1 < 0) throw new Error(`sem EXIF: ${file}`);
  const t = app1 + 6;
  const le = b.toString('ascii', t, t + 2) === 'II';
  const u16 = (o) => (le ? b.readUInt16LE(t + o) : b.readUInt16BE(t + o));
  const u32 = (o) => (le ? b.readUInt32LE(t + o) : b.readUInt32BE(t + o));
  const tag = (ifd, id) => {
    for (let i = 0, n = u16(ifd); i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (u16(e) === id) return e;
    }
    return -1;
  };
  const exifIfd = u32(tag(u32(4), 0x8769) + 8);
  const e = tag(exifIfd, 0x920a);
  if (e < 0) throw new Error(`sem distância focal: ${file}`);
  const off = u32(e + 8);
  return u32(off) / u32(off + 4);
}

const indice = [];
for (const carro of CARROS) {
  const s = carro.seq;
  const id = `seq${String(s).padStart(2, '0')}`;
  const nome = (k) => `tripod_seq_${String(s).padStart(2, '0')}_${String(k).padStart(3, '0')}.jpg`;
  const t = espalharSegundos(tempos[s - 1]);
  const volta = t[fimVolta[s - 1] - 1] - t[0];
  const t0 = t[frente[s - 1] - 1];
  const angulos = t.slice(0, fimVolta[s - 1]).map((ti) => ((((ti - t0) / volta) * 360) % 360 + 360) % 360);
  const caixas = fs.readFileSync(path.join(src, `bbox_${String(s).padStart(2, '0')}.txt`), 'utf8').trim().split('\n').map(nums);
  const focalPx = (focalMm(path.join(src, nome(1))) / LARGURA_SENSOR_MM) * 376;
  fs.mkdirSync(path.join(out, id), { recursive: true });
  const vistas = [];
  for (let k = 0; k < N; k++) {
    const alvo = (k * 360) / N;
    const dist = (a) => Math.min(Math.abs(a - alvo), 360 - Math.abs(a - alvo));
    const i = angulos.reduce((best, a, j) => (dist(a) < dist(angulos[best]) ? j : best), 0);
    const arquivo = `${String(k).padStart(2, '0')}.jpg`;
    fs.copyFileSync(path.join(src, nome(i + 1)), path.join(out, id, arquivo));
    vistas.push({ arquivo, angulo: Number(angulos[i].toFixed(2)), caixa: caixas[i].map((v) => Number(v.toFixed(1))) });
  }
  const [c, l, a, e] = carro.real;
  const meta = { nome: carro.nome, comprimento: carro.comprimento, real: { comprimento: c, largura: l, altura: a, entreEixos: e }, sentido: sentido[s - 1], focalPx: Number(focalPx.toFixed(1)), largura: 376, altura: 250, vistas };
  fs.writeFileSync(path.join(out, id, 'vistas.json'), JSON.stringify(meta, null, 1));
  indice.push({ id, nome: carro.nome });
  console.log(`${id}: ${carro.nome}, ${N} vistas, f = ${meta.focalPx} px, volta em ${volta.toFixed(1)} s`);
}
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(indice, null, 1));
