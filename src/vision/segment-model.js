// TensorFlow.js: segmentação semântica com DeepLab v3 (PASCAL VOC, pré-treinado), opcional no painel.
// Dá o "prior" do GrabCut: pixels que a rede marca como carro. Ela vê o carro inteiro, vidro e pneu incluídos, e não
// confunde o piso da cor do carro, que é onde o GrabCut só com a caixa mais erra.
// O modelo é carregado direto com tf.loadGraphModel: o pacote @tensorflow-models/deeplab pede o TF.js 3.
import * as tf from '@tensorflow/tfjs';

const URL = 'https://tfhub.dev/tensorflow/tfjs-model/deeplab/pascal/1/quantized/2/1/model.json?tfjs-format=file';
const VEHICLE = [6, 7]; // ônibus e carro, nos rótulos do PASCAL VOC
let model = null;

export async function loadDeepLab() {
  model ??= await tf.loadGraphModel(URL);
  return model;
}

// Máscara 0/1 (um byte por pixel, no tamanho da imagem) do que o DeepLab marca como veículo.
// image: canvas ou ImageData ({ data RGBA, width, height }). maxSide: lado maior na entrada da rede (513 no original).
export function vehiclePrior(image, maxSide = 513) {
  const W = image.width;
  const H = image.height;
  const scores = tf.tidy(() => {
    let rgb;
    if (image.data) {
      const rgba = tf.tensor3d(Int32Array.from(image.data), [H, W, 4], 'int32');
      rgb = tf.slice(rgba, [0, 0, 0], [H, W, 3]);
    } else {
      rgb = tf.browser.fromPixels(image);
    }
    const r = maxSide / Math.max(W, H);
    const input = tf.cast(tf.expandDims(tf.image.resizeBilinear(rgb, [Math.round(H * r), Math.round(W * r)])), 'int32');
    const labels = tf.squeeze(model.execute(input));
    const car = tf.cast(tf.logicalOr(tf.equal(labels, VEHICLE[0]), tf.equal(labels, VEHICLE[1])), 'float32');
    return tf.squeeze(tf.image.resizeBilinear(tf.expandDims(car, -1), [H, W]));
  });
  const values = scores.dataSync();
  scores.dispose();
  const out = new Uint8Array(W * H);
  for (let i = 0; i < out.length; i++) out[i] = values[i] > 0.5 ? 1 : 0;
  return out;
}
