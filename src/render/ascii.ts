// 合成层：整屏一次绘制。每个片元只做三件事——
// 找到自己属于哪一格、查这一格该画哪个字形、按图集采样上色。
// 原版这里是每帧 9.4k 次 fillText + 8k 次 shadowBlur 状态切换。

import * as THREE from 'three'
import { QUAD_VS, HASH, SKYGRAD, CLOUDS } from './glsl'
import type { Atlas } from './atlas'
import type { Grid, UniformMap } from './types'

const ASCII_FS = /* glsl */ `
uniform sampler2D tCells, tAtlas;
uniform vec2 uCellPx, uGrid, uRes;
uniform float uAtlasPitch, uAtlasPad, uTileW, uTileH;
uniform float uDpr, uScan, uExposure, uLens;
uniform vec3 uVignette;

varying vec2 vUv;

${SKYGRAD}
${HASH}
${CLOUDS}

void main() {
  // 镜头畸变：按半径移动采样点，0 = 不变形。
  // uLens > 0：采样点往中心收（凸 / 桶形，中间鼓起、四周收紧）；
  // uLens < 0：采样点往画面外推（凹 / 枕形，四周拉力，地平线两侧向上爬）。
  // 半径按宽高比归一化，宽屏才不会被拉成椭圆；四角处 r² = 1。
  float aspect = uRes.x / uRes.y;
  vec2 p = (gl_FragCoord.xy / uRes - 0.5) * vec2(aspect, 1.0);
  vec2 corner = vec2(aspect * 0.5, 0.5);
  float r2 = dot(p, p) / dot(corner, corner);
  // 往外的那个方向会采样到画面外：按最坏的角点归一化，四角原地不动，中间那段才有形变
  float f = (1.0 - uLens * r2) / (1.0 + max(-uLens, 0.0));
  vec2 q = p * f;
  q.x /= aspect;
  vec2 src = (q + 0.5) * uRes;              // 畸变后的设备像素坐标

  // 格子与图集都是整数像素，全部用整数运算 + texelFetch 精确取点，
  // 不做任何过滤——这样字形和浏览器直接 fillText 一样锐利。
  // 畸变只改「取哪一格 / 格内哪个像素」，格内偏移仍是整数，
  // 所以字不会发虚，只是靠边的一圈会被轻轻收窄（和镜头一样）。
  ivec2 cellSize = ivec2(int(uCellPx.x), int(uCellPx.y));
  ivec2 sp = ivec2(floor(src));
  ivec2 cellI = clamp(sp / cellSize, ivec2(0), ivec2(uGrid) - 1);
  ivec2 localI = clamp(sp - cellI * cellSize, ivec2(0), cellSize - 1);

  vec2 cellUv = (vec2(cellI) + 0.5) / uGrid;
  vec4 texel = texture(tCells, cellUv);

  int idx = int(texel.a * 255.0 + 0.5);
  int ax = idx * int(uAtlasPitch) + int(uAtlasPad) + localI.x;
  int ay = int(uAtlasPad) + localI.y;
  float coverage = texelFetch(tAtlas, ivec2(ax, ay), 0).a;

  // 底色永远是那张竖直渐变（相当于原版每帧铺满的 fillRect），
  // 字符只是压在它上面的笔画——这样远处稀疏的麦秆才会透出底色。
  float row = uGrid.y - 1.0 - float(cellI.y);
  float ny = (row + 0.5) / uGrid.y;
  // 云体与天体柔光要按像素算，不能按格子算：格子层的 alpha 只能存字形序号，
  // 装不下「云有多厚」；这里用像素坐标才能出柔和的云，否则一整格就是一色块。
  // 用畸变后的坐标采样，云、天体柔光、地平线辉光才会跟着镜头一起弯。
  float nxPx = src.x / uRes.x;
  float nyPx = 1.0 - src.y / uRes.y;
  vec3 bg = cloudOver(celestialGlowAt(skyGrad(ny), vec2(nxPx, nyPx)), vec2(nxPx, nyPx));
  vec3 col = mix(bg, clamp(texel.rgb, 0.0, 4.0), coverage);

  // 暗角：强度与范围由当前时刻决定（夜里更重、白天更轻）
  vec2 v = (gl_FragCoord.xy / uRes - 0.5) * vec2(1.15, 0.85);
  col *= 1.0 - uVignette.x * pow(clamp(dot(v, v) * uVignette.z, 0.0, 1.0), uVignette.y);

  // 天体高度带动的整体曝光：日出 / 日落压暗，正午与月上中天最亮
  col *= uExposure;

  // CRT 扫描线：每 3 个 CSS 像素压一条（原版是 360 次 fillRect）
  float line = mod(floor(gl_FragCoord.y / uDpr), 3.0);
  if (line < 1.0) col *= uScan;

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`

export interface AsciiUniforms extends UniformMap {
  tCells: { value: THREE.Texture | null }
  tAtlas: { value: THREE.Texture }
  uCellPx: { value: THREE.Vector2 }
  uRes: { value: THREE.Vector2 }
  uAtlasPitch: { value: number }
  uAtlasPad: { value: number }
  uTileW: { value: number }
  uTileH: { value: number }
  uDpr: { value: number }
  uScan: { value: number }
  uLens: { value: number }
}

export interface AsciiPass {
  scene: THREE.Scene
  camera: THREE.OrthographicCamera
  mesh: THREE.Mesh
  material: THREE.ShaderMaterial
  uniforms: AsciiUniforms
  setSize(res: THREE.Vector2, cellPx: THREE.Vector2, grid: Grid): void
  setSource(texture: THREE.Texture | null): void
  setAtlas(atlas: Atlas): void
}

export function makeAsciiPass(U: UniformMap, atlas: Atlas): AsciiPass {
  const uniforms: AsciiUniforms = {
    ...U,
    tCells: { value: null },
    tAtlas: { value: atlas.texture },
    uCellPx: { value: new THREE.Vector2(1, 1) },
    uRes: { value: new THREE.Vector2(1, 1) },
    uAtlasPitch: { value: atlas.pitch },
    uAtlasPad: { value: atlas.pad },
    uTileW: { value: atlas.tileW },
    uTileH: { value: atlas.tileH },
    uDpr: { value: 1 },
    uScan: { value: 0.92 },
    // 镜头畸变强度：四角处采样点向内收的比例（0 = 关掉）
    uLens: { value: 0.16 },
  }
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: QUAD_VS,
    fragmentShader: ASCII_FS,
    depthTest: false,
    depthWrite: false,
  })
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(mesh)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

  return {
    scene,
    camera,
    mesh,
    material,
    uniforms,
    setSize(res, cellPx, grid) {
      uniforms.uRes.value.copy(res)
      uniforms.uCellPx.value.copy(cellPx)
      uniforms.uGrid.value.set(grid.cols, grid.rows)
    },
    setSource(texture) {
      uniforms.tCells.value = texture
    },
    setAtlas(next) {
      uniforms.tAtlas.value = next.texture
      uniforms.uAtlasPitch.value = next.pitch
      uniforms.uAtlasPad.value = next.pad
      uniforms.uTileW.value = next.tileW
      uniforms.uTileH.value = next.tileH
    },
  }
}
