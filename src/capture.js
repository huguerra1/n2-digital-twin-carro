// Fonte de imagem: foto (exemplo ou arquivo), vídeo de arquivo ou webcam.
export class Capture {
  constructor() {
    this.source = null;
    this.kind = 'none'; // 'image' | 'video' | 'webcam'
    this.stream = null;
    this.objectUrl = null;
  }

  get live() {
    return this.kind === 'video' || this.kind === 'webcam';
  }

  get width() {
    return this.source?.videoWidth || this.source?.naturalWidth || 0;
  }

  get height() {
    return this.source?.videoHeight || this.source?.naturalHeight || 0;
  }

  get ready() {
    if (!this.source) return false;
    return this.kind === 'image' ? this.source.complete && this.width > 0 : this.source.readyState >= 2;
  }

  async loadImage(url) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    await img.decode();
    this.#replace(img, 'image');
  }

  async loadFile(file) {
    const url = URL.createObjectURL(file);
    if (file.type.startsWith('video/')) {
      const video = this.#videoElement();
      video.src = url;
      video.loop = true;
      await video.play();
      this.#replace(video, 'video');
    } else {
      await this.loadImage(url);
    }
    this.objectUrl = url;
  }

  async startWebcam() {
    // getUserMedia só funciona em localhost ou HTTPS.
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: false });
    const video = this.#videoElement();
    video.srcObject = stream;
    await video.play();
    this.#replace(video, 'webcam');
    this.stream = stream;
  }

  // Desenha o quadro atual reduzido para `maxWidth` e devolve a escala usada (canvas / fonte).
  drawTo(canvas, maxWidth) {
    const scale = Math.min(1, maxWidth / this.width);
    const w = Math.round(this.width * scale);
    const h = Math.round(this.height * scale);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(this.source, 0, 0, w, h);
    return scale;
  }

  #videoElement() {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    return video;
  }

  #replace(source, kind) {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.source instanceof HTMLVideoElement) this.source.pause();
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
    this.source = source;
    this.kind = kind;
  }
}
