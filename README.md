# Gêmeo digital de carro · PDI + CG

Atividade de laboratório (N2) de **Processamento Digital de Imagens** e **Computação Gráfica**, prof. Daniel Corrêa da Silva.

Fotos de um carro viram um gêmeo digital 3D, tudo no navegador: o TensorFlow.js acha o carro, o OpenCV.js recorta e
mede, e o Three.js monta e renderiza o modelo em tempo real.

## Versão de avaliação da reconstrução

O modo foto utiliza um molde com seções arredondadas ajustado ao contorno e às rodas detectadas. A fotografia é aplicada
às laterais, enquanto a frente, a traseira e o teto são aproximados a partir desse molde. Os valores em metros dependem
do comprimento e da proporção de largura configurados na interface.

No modo 360°, o molde é ajustado às 24 silhuetas. A opção **Usar caixas anotadas** utiliza as caixas do dataset EPFL para
inicializar a segmentação. Também é possível escolher a detecção automática e comparar o modelo com as fotografias.
O botão **Baixar modelo GLB** exporta o modelo atual. No 360°, a exportação usa pintura sólida, enquanto a projeção das
fotografias permanece disponível no visualizador.

O modo 360° ainda utiliza as sequências EPFL incluídas no projeto, com imagens de 376 × 250 pixels. A reconstrução por
fotogrametria, a importação de sequências próprias e a validação com fotos em duas alturas precisam de uma etapa posterior.

- **Aplicação publicada:** https://huguerra1.github.io/n2-digital-twin-carro/
- **Repositório:** https://github.com/huguerra1/n2-digital-twin-carro

![Modo foto: a foto lateral vira a carroceria 3D](docs/capturas/01-modo-foto.jpg)

## Integrantes

- Hugo Mourão

## Tema

Gêmeo digital de carros a partir de imagens (tema proposto pela equipe). A aplicação tem dois modos:

- **Modo foto:** uma foto lateral, um vídeo ou a webcam. O contorno do carro vira uma carroceria extrudada, as rodas
  ficam onde a transformada de Hough achou os círculos, a cor dominante pinta a lataria e a própria foto cobre a lateral.
- **Modo 360°:** 24 fotos tiradas em volta de um carro numa plataforma giratória. As silhuetas de todas as fotos
  calibram a câmera, esculpem o volume do carro (visual hull) e geram uma malha que é pintada com as próprias fotos.

## Como executar

Precisa de Node 20.19+ (testado com Node 24) e de um navegador com WebGL e aceleração de GPU (Chrome ou Edge). Na
primeira carga o modelo COCO-SSD vem de `storage.googleapis.com`, então é preciso internet.

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # gera dist/
npm run preview   # serve o dist/ em http://localhost:4173
npm test          # testes da calibração e da escultura (node --test)
```

A webcam só funciona em `localhost` ou HTTPS.

Uso:

1. Espere o painel da esquerda dizer "Pronto" (o OpenCV.js tem ~13 MB).
2. **Modo foto:** na pasta "Fonte" do painel da direita, troque a foto de exemplo, abra uma foto ou vídeo, ou ligue a
   webcam.
3. **Modo 360°:** na pasta "360° · escultura por silhuetas", escolha o carro e clique em "▶ Gerar gêmeo 360°". Quando
   ficar pronto, ligue "Comparar com a foto".
4. Todos os parâmetros de PDI, IA e 3D ficam no painel da direita (lil-gui). O FPS aparece no canto superior esquerdo
   (stats.js).

## Pipeline

```mermaid
flowchart LR
  A["Captura<br/>foto · vídeo · webcam<br/>ou 24 fotos em volta"] --> B["IA · TensorFlow.js<br/>COCO-SSD acha o carro"]
  B -- "caixa do carro" --> C["PDI · OpenCV.js<br/>suavização → GrabCut → morfologia"]
  C -- "máscara" --> D["Modo foto<br/>contorno · Hough · Canny · k-means"]
  C -- "24 máscaras" --> E["Modo 360° (Web Worker)<br/>calibração → escultura → marching cubes"]
  D -- "polígono, rodas, cor, texturas" --> F["Three.js<br/>carroceria extrudada"]
  E -- "malha + câmeras" --> G["Three.js<br/>malha pintada com as fotos (shader)"]
```

O que cada etapa entrega para a seguinte:

| Etapa | Recebe | Entrega |
| --- | --- | --- |
| COCO-SSD (TF.js) | quadro reduzido a 480 px | caixa do maior veículo (car, truck ou bus) |
| Suavização + GrabCut + morfologia | quadro e caixa | máscara binária do carro |
| Contornos e momentos | máscara | polígono da silhueta, retângulo e centróide |
| Hough (círculos) | faixa de baixo do carro | centro e raio das duas rodas |
| Canny | quadro suavizado, só dentro da máscara | textura "blueprint" |
| k-means em Lab | pixels do carro | paleta; a cor maior pinta a lataria |
| Three.js (modo foto) | tudo acima | `ExtrudeGeometry` do polígono, em metros pelo comprimento informado |
| Calibração (Nelder–Mead) | 24 máscaras e o ângulo de cada foto | altura da câmera, desvio do centro da imagem, eixo da plataforma |
| Escultura por silhuetas | máscaras e câmeras | grade de voxels ocupados |
| Marching cubes | voxels suavizados | malha (posições e normais) em metros |
| Shader (modo 360°) | malha, fotos e matrizes das câmeras | cor de cada ponto, tirada da foto que o vê mais de frente |

A cena depende do processamento: sem a máscara do OpenCV não existe carroceria, e sem a caixa da IA o GrabCut não tem
de onde começar.

## Técnicas de PDI (OpenCV.js)

Todas em `src/vision/opencv.js`. Os parâmetros ficam na pasta "PDI · OpenCV.js" do painel.

| Categoria | Operação | Para quê | Parâmetro no painel |
| --- | --- | --- | --- |
| Espaço de cor | `cvtColor` RGBA→RGB, RGB→cinza, RGB→Lab | segmentar, achar bordas, agrupar cores | — |
| Suavização | bilateral, gaussiano ou mediana | tirar ruído e reflexo antes de segmentar | Suavização, Tamanho do filtro, Sigma cor |
| Segmentação | GrabCut iniciado pela caixa da IA, limiarização binária | máscara do carro | Margem da caixa, Iterações e Largura do GrabCut |
| Morfologia | fechamento e abertura com elemento elíptico | tapar vidros e tirar ilhas de ruído | Kernel morfologia |
| Contornos e momentos | `findContours`, `approxPolyDP`, `boundingRect`, `moments`, `convexHull` | silhueta, centróide e teto do modo 360° | Simplificação contorno, Envoltória no topo |
| Bordas | Canny | textura "blueprint" | Canny limiar baixo e alto |
| Transformada de Hough | `HoughCircles` | posição e tamanho das rodas | Hough acumulador |
| Agrupamento | k-means (`cv.kmeans`) em Lab | paleta e cor da lataria | k (cores) |
| Transformação geométrica | `resize` e ROI | caber no orçamento de tempo | Largura de trabalho, Largura GrabCut |

![Textura "blueprint": bordas de Canny só dentro da máscara](docs/capturas/02-modo-foto-blueprint.jpg)

## IA (TensorFlow.js)

- Modelo pré-treinado **COCO-SSD** (`lite_mobilenet_v2`, o mais leve) no backend WebGL, em `src/vision/model.js`.
- A caixa do veículo é a entrada do GrabCut: tudo fora dela vira fundo. Sem detecção, o modo foto usa quase o quadro
  inteiro e o modo 360° usa a caixa anotada no dataset.
- Em vídeo e webcam a detecção roda a cada "Intervalo ao vivo" (400 ms por padrão) e a cena renderiza todo quadro. No
  modo 360°, roda nas 24 fotos e de novo, ao vivo, enquanto a volta é reproduzida.

## Computação gráfica (Three.js)

- **Cena** (`src/scene/scene.js`): câmera perspectiva com `OrbitControls`; luz hemisférica, direcional com sombra e
  pontual de recorte (cor ajustável no painel); mapa de ambiente para os reflexos; névoa e chão.
- **Modo foto** (`src/scene/objects.js`): `ExtrudeGeometry` do polígono do OpenCV com chanfro e UV próprio, para a foto
  recortada encaixar no contorno; lataria em `MeshPhysicalMaterial` com verniz na cor do k-means; rodas em
  `CylinderGeometry` com o recorte de cada roda como textura.
- **Texturas dinâmicas** (`CanvasTexture`): o painel ao fundo mostra a entrada com as anotações e é atualizado a cada
  quadro em vídeo e webcam; a lateral alterna entre foto, Canny e máscara.
- **Modo 360°** (`src/scene/twin360.js`): a malha do marching cubes chega do worker em etapas, e dá para ver o bloco
  sendo esculpido. Um shader injetado no `MeshStandardMaterial` projeta as 24 fotos na malha. "Comparar com a foto" põe
  a câmera da cena na câmera calibrada, com a foto ao fundo.
- **Animação:** `renderer.setAnimationLoop` com montagem da carroceria, plataforma girando, rodas girando e a volta das
  fotos no modo 360°.

![Modo 360°: malha esculpida pelas silhuetas e pintada com as fotos](docs/capturas/03-modo-360.jpg)

![Comparar com a foto: o gêmeo sobre a foto, visto pela câmera calibrada](docs/capturas/04-modo-360-comparar.jpg)

## Desempenho e memória

- A IA e o PDI rodam em resolução reduzida (480 px; GrabCut em até 240 px). Em vídeo e webcam a análise roda em
  intervalos e a renderização, a cada quadro.
- O trabalho pesado do modo 360° (GrabCut de cada foto, calibração, escultura e marching cubes) roda num Web Worker,
  para a cena seguir renderizando.
- Todo `cv.Mat` criado é registrado e liberado com `delete()` num `finally` (`src/vision/opencv.js`). O tensor de
  entrada do TF.js é liberado com `dispose()` depois de cada detecção, e o painel mostra a contagem de tensores
  ("Tensores TF") para conferir que ela não cresce.
- Sem aceleração de GPU no navegador (confira em `chrome://gpu`), o TF.js cai para a CPU e a detecção passa de um
  segundo por quadro.

## Estrutura

```text
src/
  main.js            inicialização, loop de renderização e modo foto
  capture.js         foto, vídeo e webcam
  mode360.js         modo 360°: fotos → IA → worker → cena
  ui.js              painel lil-gui e stats.js
  vision/
    model.js         TensorFlow.js (COCO-SSD)
    opencv.js        OpenCV.js: segmentação, contorno, Hough, Canny, k-means
    hull.js          calibração e escultura por silhuetas, em JS puro (testado no Node)
    hull.worker.js   worker: GrabCut de cada foto, calibração, escultura e marching cubes
  scene/
    scene.js         renderer, câmera, luzes, chão e painel
    objects.js       gêmeo do modo foto
    twin360.js       gêmeo do modo 360° (textura projetiva)
public/assets/       fotos de exemplo e as 4 sequências 360°
tools/preparar-360.mjs   prepara as fotos do dataset EPFL (roda uma vez)
tests/hull.test.mjs      testes com um carro sintético e câmera conhecida
```

## Testes

`npm test` roda dois testes com um "carro" sintético (uma caixa) e câmera conhecida:

- com a câmera certa, a escultura não remove nenhum voxel de dentro do carro;
- a calibração recupera a câmera só a partir das silhuetas.

## Publicação

O workflow `.github/workflows/deploy.yml` gera o build e publica no GitHub Pages a cada push na `main`. Configuração
de uma vez só: em Settings → Pages, escolha "GitHub Actions" em Source. O `base: './'` do `vite.config.js` faz o build
funcionar dentro de `/n2-digital-twin-carro/`.

## Créditos

**Fotos 360°:** EPFL Multi-View Car Dataset (GIMS08), CVLab – EPFL, com uso livre para pesquisa. Foram usadas 24 fotos de
cada uma das sequências 2, 6, 8 e 11 (`tools/preparar-360.mjs`). Referência pedida pelos autores: OZUYSAL, M.;
LEPETIT, V.; FUA, P. Pose estimation for category specific multiview object localization. In: IEEE Conference on
Computer Vision and Pattern Recognition, 2009, Miami. p. 778-785. DOI: 10.1109/CVPR.2009.5206633.

**Fotos de exemplo** (Wikimedia Commons, reduzidas para o app):

- [Toyota Yaris](https://commons.wikimedia.org/wiki/File:Toyota_Yaris_(Side)_(2),_Jakarta,_Indonesia.jpg):
  RichardSummersault, CC0.
- [Ford Fiesta](https://commons.wikimedia.org/wiki/File:Ford_2011_Fiesta_Right_Side.jpg): Tabercil,
  [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/).
- [IZH 21251](https://commons.wikimedia.org/wiki/File:IZH_21251_green_colored_(side_view).jpg): Bum, domínio público.

**Bibliotecas:** Three.js e os addons `OrbitControls`, `RoomEnvironment` e `MarchingCubes` (MIT), OpenCV.js pelo pacote
`@techstark/opencv-js` (Apache 2.0), TensorFlow.js e COCO-SSD (Apache 2.0), lil-gui (MIT), stats.js (MIT) e Vite
(MIT).

**Uso de IA generativa:** o código e esta documentação foram desenvolvidos com apoio do assistente de programação Kiro
(IA generativa), uso permitido pelas regras da atividade desde que citado aqui.
