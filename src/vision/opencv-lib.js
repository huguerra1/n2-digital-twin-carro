// Import estático do pacote: com `import()` direto nele, o build embrulha a Promise do OpenCV num objeto que quebra o `await`.
import cvModule from '@techstark/opencv-js';
export { cvModule };
