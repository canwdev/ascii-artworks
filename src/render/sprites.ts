// 精灵层：星点、星座、萤火、雨雪落叶、飞鸟、风机。
// 这些元素一格一个，数量只有几百，所以在 CPU 侧维护列表，
// 一帧一次实例化写进同一张 cell RT —— 没有 fillText，也没有逐字阴影。

import * as THREE from 'three'
import type { UniformMap } from './types'

// 实例上限：4K + 最小密度（约 9 万格）时天气 / 萤火 / 星点加起来会接近两千，
// 再加上鸟群、流星、溅起的草粒，留到 4096 才不会被静默截断
const CAPACITY = 4096

const SPRITE_VS = /* glsl */ `
in vec2 aCorner;
in vec2 aCell;
in float aGlyph;
in vec3 aColor;
in float aGlow;

uniform float uCols, uRows;

varying vec3 vColor;
varying float vGlyph;
varying float vGlow;

void main() {
  vColor = aColor;
  vGlyph = aGlyph;
  vGlow = aGlow;
  gl_Position = vec4(
    ((aCell.x + aCorner.x) / uCols) * 2.0 - 1.0,
    1.0 - ((aCell.y + aCorner.y) / uRows) * 2.0,
    0.0,
    1.0
  );
}`

const SPRITE_FS = /* glsl */ `
varying vec3 vColor;
varying float vGlyph;
varying float vGlow;
void main() {
  vec3 c = vColor;
  if (vGlow > 0.0) c *= 1.0 + 0.2 * vGlow;
  // 字形序号走 alpha 通道的 8 位精度 → 图集最多 255 个字模（见 atlas.ts 的 GLYPH_LIMIT）
  gl_FragColor = vec4(clamp(c, 0.0, 6.0), vGlyph / 255.0);
}`

export interface SpriteLayer {
  scene: THREE.Scene
  camera: THREE.OrthographicCamera
  mesh: THREE.Mesh
  material: THREE.ShaderMaterial
  /** 扁平实例数据，每个实例 7 个数：col, row, glyph, r, g, b, glow */
  upload(list: number[]): number
}

export function makeSprites(U: UniformMap): SpriteLayer {
  const geo = new THREE.InstancedBufferGeometry()
  geo.setIndex([0, 1, 2, 2, 1, 3])
  geo.setAttribute('aCorner', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2))
  geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(4 * 3), 3))

  const cell = new Float32Array(CAPACITY * 2)
  const glyph = new Float32Array(CAPACITY)
  const color = new Float32Array(CAPACITY * 3)
  const glow = new Float32Array(CAPACITY)

  const aCell = new THREE.InstancedBufferAttribute(cell, 2)
  const aGlyph = new THREE.InstancedBufferAttribute(glyph, 1)
  const aColor = new THREE.InstancedBufferAttribute(color, 3)
  const aGlow = new THREE.InstancedBufferAttribute(glow, 1)
  aCell.setUsage(THREE.DynamicDrawUsage)
  aGlyph.setUsage(THREE.DynamicDrawUsage)
  aColor.setUsage(THREE.DynamicDrawUsage)
  aGlow.setUsage(THREE.DynamicDrawUsage)

  geo.setAttribute('aCell', aCell)
  geo.setAttribute('aGlyph', aGlyph)
  geo.setAttribute('aColor', aColor)
  geo.setAttribute('aGlow', aGlow)
  geo.instanceCount = 0

  const material = new THREE.ShaderMaterial({
    uniforms: U,
    vertexShader: SPRITE_VS,
    fragmentShader: SPRITE_FS,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  })
  const mesh = new THREE.Mesh(geo, material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(mesh)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

  return {
    scene,
    camera,
    mesh,
    material,
    upload(list) {
      const n = Math.min(list.length / 7, CAPACITY)
      // 一帧里没有精灵就不必上传任何东西（空数组时也不要留 updateRange）
      if (n <= 0) {
        geo.instanceCount = 0
        return 0
      }
      for (let i = 0; i < n; i++) {
        const o = i * 7
        cell[i * 2] = list[o]
        cell[i * 2 + 1] = list[o + 1]
        glyph[i] = list[o + 2]
        color[i * 3] = list[o + 3]
        color[i * 3 + 1] = list[o + 4]
        color[i * 3 + 2] = list[o + 5]
        glow[i] = list[o + 6]
      }
      // 缓冲按 CAPACITY 预分配，只上传真正用到的前缀：
      // 否则每帧要把整块（几千个实例）重推一次，而实际只用了前几百个
      aCell.clearUpdateRanges()
      aCell.addUpdateRange(0, n * 2)
      aGlyph.clearUpdateRanges()
      aGlyph.addUpdateRange(0, n)
      aColor.clearUpdateRanges()
      aColor.addUpdateRange(0, n * 3)
      aGlow.clearUpdateRanges()
      aGlow.addUpdateRange(0, n)
      aCell.needsUpdate = true
      aGlyph.needsUpdate = true
      aColor.needsUpdate = true
      aGlow.needsUpdate = true
      geo.instanceCount = n
      return n
    },
  }
}
