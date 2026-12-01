import { defineConfig } from 'vite';

export default defineConfig({
  // Caminho relativo: o build funciona no GitHub Pages (/<repo>/), Vercel ou Netlify sem mudar nada.
  base: './',
  // O worker do modo 360° carrega o OpenCV sob demanda (import dinâmico), o que exige worker em formato ES.
  worker: { format: 'es' },
  build: {
    // O opencv.js sozinho tem ~13 MB; o aviso padrão de 500 kB não ajuda aqui.
    chunkSizeWarningLimit: 16000,
  },
});
