// 麦田层：一株 = 一格。风场在顶点着色器里算（原本每帧 8.3k 次 CPU 噪声），
// 字符由 bend 选 8 个角度的笔画（living-ascii 的图集思路），
// 每格只跑一个片元，整层与屏分辨率无关。

import * as THREE from 'three'
import { HASH, WIND, SKYGRAD } from './glsl'
import type { Grid, UniformMap } from './types'

const FIELD_VS = /* glsl */ `
in vec2 aCorner;
in vec2 aCell;                 // x: 列, y: 行（0 在顶部）

uniform float uCols, uRows, uHorizon;

varying float vBend, vCrest, vDepth, vHsh, vEdge, vRow, vNy, vRipple, vNx;

${HASH}
${WIND}

void main() {
  float col = aCell.x;
  float row = aCell.y;
  float nx = (col + 0.5) / uCols;
  float ny = (row + 0.5) / uRows;

  // 与天空交界的抖动地平线：每个列自己的高度
  float edgeRow = uHorizon + floor(windWave(vec2(nx, 0.37), uTime) * 1.45 + 0.5);

  float cellHash = hash2(vec2(col, row));
  float rowSeed = hash2(vec2(row * 1.7, 9.3));
  float clump = sin(col * 0.45 + rowSeed * 6.2832) * 0.5 + 0.5;

  // 稀疏度剔除：整株退化到屏幕外，连片元都不产生
  if (row < edgeRow || cellHash < uSparsity + (1.0 - clump) * 0.14) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  float wave = windWave(vec2(nx, ny), uTime);
  vBend = clamp(wave, -1.6, 1.6);
  vCrest = clamp((wave + 0.45) * 0.55, 0.0, 1.0);
  vDepth = clamp((row - uHorizon) / max(1.0, uRows - 1.0 - uHorizon), 0.0, 1.0);
  vHsh = cellHash;
  vEdge = edgeRow;
  vRow = row;
  vNy = ny;
  vNx = nx;
  // 涟漪环的影响：既参与形变，也在片元里单独提亮一遍
  vRipple = clamp(rippleRing(vec2(nx, ny)), 0.0, 1.0);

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
uniform float uHeads[6];
uniform float uStalks[4];
uniform vec3 uWheatShadow, uWheatBase, uWheatCrest, uWheatLight;

varying float vBend, vCrest, vDepth, vHsh, vEdge, vRow, vNy, vRipple, vNx;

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
    float bin = mod(floor(ang / 0.3926991 + 0.5), 8.0);
    float wgt = depth < 0.35 ? 0.0 : (depth < 0.65 ? 1.0 : (depth < 0.85 ? 2.0 : 3.0));
    idx = uStrokeBase + wgt * 8.0 + bin;
  }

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

  // 点击涟漪扫过的地方要亮起来：秋日的暗金底色上，原来的波纹只改字形、不抬明度，看着发闷
  float rippleLight = smoothstep(0.15, 0.95, vRipple) * 0.55;
  ink = mix(ink, uWheatLight, rippleLight * (isHead ? 0.5 : 0.38));
  ink = mix(ink, vec3(1.0, 0.97, 0.88), rippleLight * vCrest * 0.12);

  // 每格微小的明暗抖动，避免整片田变成一块平涂
  ink *= 0.93 + h * 0.14;

  // 空气透视：远处让位给天空底色，近处墨色更实
  float alpha = mix(0.96, 0.62, lit);
  // 涟漪经过时让墨色稍稍更实，避免近处被抖动的明暗吃掉光
  alpha = mix(alpha, 0.96, rippleLight * 0.5);
  vec3 rgb = mix(celestialGlowAt(skyGrad(vNy), vec2(vNx, vNy)), ink, alpha);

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
