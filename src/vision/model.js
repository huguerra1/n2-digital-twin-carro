// TensorFlow.js: detecção do carro com COCO-SSD (pré-treinado).
import * as tf from '@tensorflow/tfjs';
import * as cocoSsd from '@tensorflow-models/coco-ssd';

const VEHICLE_CLASSES = new Set(['car', 'truck', 'bus']);
let model = null;

export async function loadModel() {
  await tf.setBackend('webgl');
  await tf.ready();
  // lite_mobilenet_v2 é o mais leve: dá para rodar em tempo real junto com o OpenCV e o Three.js.
  model = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
}

// Devolve o maior veículo detectado no canvas: { bbox: [x, y, w, h], label, score } ou null.
export async function detectCar(canvas, minScore) {
  const input = tf.browser.fromPixels(canvas);
  let predictions;
  try {
    predictions = await model.detect(input, 10, minScore);
  } finally {
    input.dispose();
  }
  let best = null;
  for (const p of predictions) {
    if (!VEHICLE_CLASSES.has(p.class)) continue;
    const area = p.bbox[2] * p.bbox[3];
    if (!best || area > best.area) best = { bbox: p.bbox, label: p.class, score: p.score, area };
  }
  return best;
}

export function tensorCount() {
  return tf.memory().numTensors;
}
