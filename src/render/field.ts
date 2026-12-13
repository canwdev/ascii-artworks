// 麦田层：一株 = 一格。风场在顶点着色器里算（原本每帧 8.3k 次 CPU 噪声），
// 字符由 bend 选 BINS 个角度的笔画（living-ascii 的图集思路），
// 每格只跑一个片元，整层与屏分辨率无关。

import * as THREE from 'three'
import { ASPECT, HASH, WIND, SKYGRAD } from './glsl'
import type { Grid, UniformMap } from './types'

const FIELD_VS = /* glsl */ `
in vec2 aCorner;
in vec2 aCell;                 // x: 列, y: 行（0 在顶部）

uniform float uCols, uRows, uHorizon;
// xy: 哈希域偏移，z: 草簇相位。同一屏内固定，换一屏才变——
// 于是每次打开草的成片纹路都不一样，但不会随时间闪。
uniform vec3 uFieldSeed;

varying float vBend, vCrest, vDepth, vHsh, vEdge, vRow, vNy, vRipple, vNx, vGust;

${ASPECT}
${HASH}
${WIND}

void main() {
  float col = aCell.x;
  float row = aCell.y;
  float nx = (col + 0.5) / uCols;
  float ny = (row + 0.5) / uRows;

  // 与天空交界的抖动地平线：每个列自己的高度
  float edgeRow = uHorizon + floor(windWave(vec2(nx, 0.37), uTime, 0.0) * 1.45 + 0.5);

  float cellHash = hash2(vec2(col + uFieldSeed.x * 37.0, row + uFieldSeed.y * 53.0));
  float rowSeed = hash2(vec2(row * 1.7 + uFieldSeed.y * 11.0, 9.3 + uFieldSeed.x * 7.0));
  float clump = sin(col * 0.45 + rowSeed * 6.2832 + uFieldSeed.z * 6.2832) * 0.5 + 0.5;

  // 阵风包络：摆幅与迎光闪共用这一份（一株一个值，片元里当 varying 用）
  float gust = windGust(vec2(nx, ny), uTime);
  vGust = gust;

  // 涟漪环只求一次：既参与形变，也在片元里单独提亮一遍
  float ring = rippleRing(vec2(nx, ny));
  float ringFill = clamp(ring, 0.0, 1.0);

  // 稀疏度剔除：整株退化到屏幕外，连片元都不产生。
  // 但冬天的田本来就稀（sparsity 0.24），环再被随机剔除就断成一串虚线——
  // 因此涟漪经过时把筛子放开，环才是一道实带而不是散点。
  if (row < edgeRow || cellHash < (uSparsity + (1.0 - clump) * 0.14) * (1.0 - ringFill)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  float wave = windWaveG(vec2(nx, ny), uTime, ring, gust);
  vBend = clamp(wave, -1.6, 1.6);
  vCrest = clamp((wave + 0.45) * 0.55, 0.0, 1.0);
  vDepth = clamp((row - uHorizon) / max(1.0, uRows - 1.0 - uHorizon), 0.0, 1.0);
  vHsh = cellHash;
  vEdge = edgeRow;
  vRow = row;
  vNy = ny;
  vNx = nx;
  // 涟漪环的影响：既参与形变，也在片元里单独提亮一遍
  vRipple = ringFill;

  // 一格一个像素的四边形，直接落在 cell RT 上
  gl_Position = vec4(
    ((col + aCorner.x) / uCols) * 2.0 - 1.0,
    1.0 - ((row + aCorner.y) / uRows) * 2.0,
    0.0,
    1.0
  );
}`

const FIELD_FS = /* glsl */ `
uniform float uHorizon, uStrokeBase, uHeadCount, uStalkCount;
// 笔画档数 / 档宽：与图集的 BINS 同源（uBinStep = PI / uBins），
// 写死在着色器里就会和图集脱钩
uniform float uBins, uBinStep;
uniform float uHeads[6];
uniform float uStalks[4];
uniform vec3 uWheatShadow, uWheatBase, uWheatCrest, uWheatLight;
// 0..1：地面亮到什么程度就该把涟漪「反相」——冬天地面接近纯白，往白里再提根本不动，
// 改成往阴影里压，雪面上那道蓝紫色的暗环才读得出来。
uniform float uRippleShade;

varying float vBend, vCrest, vDepth, vHsh, vEdge, vRow, vNy, vRipple, vNx, vGust;

${ASPECT}
${SKYGRAD}

void main() {
  float bend = vBend;
  float depth = vDepth;
  float h = vHsh;
  float lit = 1.0 - depth;

  float stalkPhase = mod((vRow - uHorizon) * 0.62 + h * 0.85, 1.0);
  bool isHead = (vRow <= vEdge + 1.0) || (stalkPhase < (0.38 + depth * 0.12));

  float idx;
  if (isHead) {
    // 穗头保留季节字符（秋 '#$%*@"'、冬 'i:._*' ...）
    int i0 = int(floor(h * uHeadCount));
    if (bend < -0.35) i0 = int(mod(float(i0) + 1.0, uHeadCount));
    idx = uHeads[i0];
  } else if (abs(bend) <= 0.24) {
    // 直立株：与原版一致，从当季茎字符里取（'|' 'l' '!' ';' ...）
    idx = uStalks[int(floor(h * uStalkCount))];
  } else {
    // 弯下去的株：交给笔画图集，bend 决定角度、depth 决定粗细，
    // 于是同一个字符会随草叶连续转向（living-ascii 的做法）
    float ang = 1.5707963 - bend * 0.95;
    float bin = mod(floor(ang / uBinStep + 0.5), uBins);
    float wgt = depth < 0.35 ? 0.0 : (depth < 0.65 ? 1.0 : (depth < 0.85 ? 2.0 : 3.0));
    idx = uStrokeBase + wgt * uBins + bin;
  }

  // 涟漪不再给格子换字形：环推过来只动 bend（草被按下去又弹起来）与亮度。
  // 早先每格按 6Hz 在笔画族 / 当季字符之间跳档，一轮环扫过去整片字都在闪，
  // 喧宾得主——那版已经把环的效果交给风波浪与提亮来表达了。

  // 穗头是受光的尖，茎是身后的体：两者之间的明暗差就是田的质感
  vec3 ink;
  if (isHead) {
    float tip = clamp(vCrest * (0.32 + lit * 0.55) + 0.14, 0.0, 1.0);
    ink = mix(uWheatBase, uWheatCrest, tip);
    // 远处迎光的穗头再亮一档（原版的 shadowBlur 辉光，这里用提亮代替）
    float glow = (vCrest > 0.82 && depth > 0.35) ? 0.28 : 0.0;
    ink = mix(ink, uWheatCrest, glow);
  } else {
    ink = mix(uWheatShadow, uWheatBase, lit * 0.34);
  }
  // 风吹过时波峰接住光：整片田的金色高光就是靠这一项闪出来的
  float shimmer = clamp(vCrest * (0.4 + depth * 0.5) + (isHead ? 0.06 : 0.0), 0.0, 1.0);
  ink = mix(ink, uWheatLight, shimmer * (isHead ? 0.55 : 0.34));

  // 涟漪扫过的地方要看得出来：秋日的暗金底上提亮就行，
  // 但冬天地面已经接近纯白，再往白里提是没有余量的。
  // 所以看底色亮度选方向：暗底提亮，亮底（雪）压成阴影环；
  // uRippleShade 是整屏的「这张调色板有多亮」，再按每格墨色亮度收一道，
  // 于是同一道环在近处是蓝影、在远处的暗田上仍是高光。
  float rippleLight = smoothstep(0.15, 0.95, vRipple) * 0.55;
  float inkLum = dot(ink, vec3(0.299, 0.587, 0.114));
  float shadeAmt = uRippleShade * smoothstep(0.35, 0.78, inkLum);
  vec3 ringInk = mix(uWheatLight, uWheatShadow, shadeAmt);
  ink = mix(ink, ringInk, rippleLight * (isHead ? 0.5 : 0.38));
  // 亮底不要叠这层白高光，否则会把刚压下去的暗环又冲淡
  ink = mix(ink, vec3(1.0, 0.97, 0.88), rippleLight * vCrest * 0.12 * (1.0 - shadeAmt));

  // 迎光闪：草叶转到与光线垂直的角度才亮一下（细长物的各向异性高光）。
  // 「波峰亮」是整片同时明暗；这一项让阵风扫过时草叶依次转到迎光角度，
  // 闪的是一条斜着掠过田面的光带，而不是整屏一起呼吸。
  // 角度与上面选笔画时同源，光从天体那一侧来（天体关掉时只留三成左右）。
  float ang = 1.5707963 - bend * 0.95;
  vec3 T = normalize(vec3(cos(ang), sin(ang), 0.55));
  vec2 toL = vec2(uCelestial.x - vNx, (vNy - uCelestial.y) * 0.8) + vec2(0.0, 0.35);
  vec3 H = normalize(vec3(normalize(toL), 0.9));
  float th = dot(T, H);
  float glint = pow(max(0.0, 1.0 - th * th), 40.0);
  float glintAmt = glint
    * (0.12 + 0.88 * vGust)
    * smoothstep(0.15, 0.6, uCelestial.z)
    * (isHead ? 1.0 : 0.5)
    * (0.3 + 0.7 * lit);
  // 往天体光色里混（日落是暖金、月夜是冷白）：光斑该是光，不是一层白酱
  ink = mix(ink, mix(uCelestialTint, uWheatLight, 0.25), clamp(glintAmt, 0.0, 0.52));

  // 每格微小的明暗抖动，避免整片田变成一块平涂
  ink *= 0.93 + h * 0.14;

  // 空气透视：远处让位给天空底色，近处墨色更实
  float alpha = mix(0.96, 0.62, lit);
  // 涟漪经过时让墨色稍稍更实，避免近处被抖动的明暗吃掉光
  alpha = mix(alpha, 0.96, rippleLight * 0.5);
  vec3 rgb = mix(celestialGlowAt(skyGrad(vec2(vNx, vNy)), vec2(vNx, vNy)), ink, alpha);

  gl_FragColor = vec4(rgb, idx / 255.0);
}`

export interface FieldPass {
  scene: THREE.Scene
  camera: THREE.OrthographicCamera
  mesh: THREE.Mesh
  material: THREE.ShaderMaterial
  rebuild(grid: Grid): void
  count(): number
}

function buildGeometry(grid: Grid): THREE.InstancedBufferGeometry {
  const { cols, rows, horizonRow } = grid
  const startRow = Math.max(0, horizonRow - 3)
  const rowCount = Math.max(0, rows - startRow)
  const count = cols * rowCount

  const geo = new THREE.InstancedBufferGeometry()
  geo.setIndex([0, 1, 2, 2, 1, 3])
  geo.setAttribute('aCorner', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2))
  // three 需要一个 position 才能算顶点数，真实位置在着色器里生成
  geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(4 * 3), 3))

  const cells = new Float32Array(count * 2)
  let i = 0
  for (let row = startRow; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      cells[i++] = col
      cells[i++] = row
    }
  }
  geo.setAttribute('aCell', new THREE.InstancedBufferAttribute(cells, 2))
  geo.instanceCount = count
  return geo
}

export function makeField(U: UniformMap, grid: Grid): FieldPass {
  const material = new THREE.ShaderMaterial({
    uniforms: U,
    vertexShader: FIELD_VS,
    fragmentShader: FIELD_FS,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  })
  const mesh = new THREE.Mesh(buildGeometry(grid), material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(mesh)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

  return {
    scene,
    camera,
    mesh,
    material,
    rebuild(next) {
      const old = mesh.geometry
      mesh.geometry = buildGeometry(next)
      old.dispose()
    },
    count: () => (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount,
  }
}
