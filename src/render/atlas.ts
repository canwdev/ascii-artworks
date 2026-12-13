// 字符图集：按「当前字号 × devicePixelRatio」一比一光栅化，一次建好，
// 运行时全部在片元着色器里查表 —— 文字的抗锯齿、笔画粗细与浏览器 fillText 等价，
// 但每帧不再有 9.4k 次 fillText 和 8k 次 shadowBlur。
//
// 图集分两段：
//   1. 原版用到的所有字（四季 heads / stalks 的并集 + 云、山、风机、粒子）
//   2. living-ascii 的笔画族：BINS 个角度 × WEIGHTS 档粗细，麦浪与叶片都按 bend 取一件
//
// 扩字表之前先看这两条上限：
//   - 字形序号最终落在 8 位通道里（sprites / field 都是 idx / 255.0）→ 最多 255 个字模；
//   - 图集是单行排布（单行宽 = count × pitch），按 pitch 17 算，排到 4096 约 240 个字模，
//     而移动端 MAX_TEXTURE_SIZE 常见就是 4096。真要往两百字以上扩，先把图集改成
//     二维网格（着色器里 idx → 行列），别在单行上硬塞。

import * as THREE from 'three'
import { SEASON_KEYS, SEASONS } from '../state/palette'

// 顺序即索引：第一个必须是空格（0 号是 glyphOf 的兜底，等于「这一格不画字」）
export const RAMP = ' .:-+=o*#@'
export const CLOUD_CHARS = ['.', '-', '~', '=', '=', '=']
export const HILL_TOP_CHARS = ['_', '.']
// 实心块：木屋这类「得有面积」的物体用它们铺，字符再密也是镂空的，读不出是个房子。
// 只取四档灰度（全块 / 中阴 / 轻阴 / 淡阴），够区分屋顶、墙、玻璃、雪。
// 这几个码位在 Consolas / Segoe UI Symbol / 各平台等宽字体里都有，不引入外部字体。
export const SOLID_CHARS = ['█', '▓', '▒', '░']
/** 笔画角度档数：15° 一档。原来是 8 档（22.5°），长麦叶上能看出折角 */
export const BINS = 12
export const WEIGHTS = 4
/** 字形序号要挤进 8 位通道，这是硬上限 */
export const GLYPH_LIMIT = 255

const STROKE_WEIGHT = [1, 1.55, 2.1, 2.7]
const PAD = 4
const FONT_STACK =
  '"JetBrains Mono", "Fira Code", "SF Mono", "Cascadia Code", Consolas, monospace'

export interface AtlasOptions {
  tileW?: number
  tileH?: number
  fontPx?: number
}

export interface Atlas {
  texture: THREE.CanvasTexture
  canvas: HTMLCanvasElement
  count: number
  chars: string[]
  charIndex: Map<string, number>
  strokeBase: number
  bins: number
  weights: number
  tileW: number
  tileH: number
  pad: number
  pitch: number
  atlasW: number
  atlasH: number
  glyphOf: (ch: string) => number
}

function collectChars(): string[] {
  const list: string[] = []
  const seen = new Set<string>()
  const add = (ch: string) => {
    if (!ch || seen.has(ch)) return
    seen.add(ch)
    list.push(ch)
  }
  for (const ch of RAMP) add(ch)
  for (const ch of CLOUD_CHARS) add(ch)
  for (const ch of HILL_TOP_CHARS) add(ch)
  for (const ch of SOLID_CHARS) add(ch)
  // 只登记真正会被引用的字（'(' ')' 早就没人用了，一并清掉）
  for (const ch of ['^', '/', '\\', '|', 'l', '!', ';', 'i', 'v', 'w', 'c', '·', '+', '@']) add(ch)
  for (const key of SEASON_KEYS) {
    for (const ch of SEASONS[key].heads) add(ch)
    for (const ch of SEASONS[key].stalks) add(ch)
  }
  return list
}

const CHARS = collectChars()
const CHAR_INDEX = new Map(CHARS.map((ch, i) => [ch, i]))
/** 未登记字符的告警只打一次，别让 resize 重建图集时刷屏 */
const WARNED = new Set<string>()

function drawStroke(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  bin: number,
  weight: number,
  tileW: number,
) {  const theta = (bin / BINS) * Math.PI
  const dx = Math.cos(theta)
  const dy = -Math.sin(theta) // canvas y 向下
  const len = tileW * 0.42
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = STROKE_WEIGHT[weight]
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(cx - dx * len, cy - dy * len)
  ctx.lineTo(cx + dx * len, cy + dy * len)
  ctx.stroke()
}

// 实心块不能走 fillText：字体里的 U+2580 系列只占字身那一块，
// 行间会留缝，一块“实心墙”会被切成横条。这里直接按图块像素画棋盘，
// 铺满整个格子，相邻格才能接成一整块面。
function drawSolid(
  ctx: CanvasRenderingContext2D,
  ch: string,
  ox: number,
  oy: number,
  tileW: number,
  tileH: number,
) {
  const mode = ch === '█' ? 0 : ch === '▓' ? 1 : ch === '▒' ? 2 : 3
  ctx.fillStyle = '#fff'
  for (let y = 0; y < tileH; y++) {
    for (let x = 0; x < tileW; x++) {
      const px = x % 2
      const py = y % 2
      const on =
        mode === 0 ? true : mode === 1 ? px === 0 || py === 0 : mode === 2 ? (px + py) % 2 === 0 : px === 0 && py === 0
      if (on) ctx.fillRect(ox + x, oy + y, 1, 1)
    }
  }
}

export function buildAtlas({ tileW = 9, tileH = 16, fontPx = 14 }: AtlasOptions = {}): Atlas {
  const strokeBase = CHARS.length
  const count = strokeBase + BINS * WEIGHTS
  if (count > GLYPH_LIMIT) {
    throw new Error(`字符图集超限：${count} > ${GLYPH_LIMIT}（字形序号只有 8 位）`)
  }
  const pitch = tileW + PAD * 2
  const atlasW = count * pitch
  const atlasH = tileH + PAD * 2

  const canvas = document.createElement('canvas')
  canvas.width = atlasW
  canvas.height = atlasH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas context unavailable')
  ctx.clearRect(0, 0, atlasW, atlasH)
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.font = `${Math.round(fontPx)}px ${FONT_STACK}`

  // 落点必须落在整数像素上：半像素偏移会让 14px 的字在画布里被横向抹成 2px 灰边
  const topInset = Math.max(0, Math.round(tileH * 0.06))
  CHARS.forEach((ch, i) => {
    const ox = i * pitch + PAD
    if (SOLID_CHARS.includes(ch)) {
      drawSolid(ctx, ch, ox, PAD, tileW, tileH)
      return
    }
    const advance = ctx.measureText(ch).width
    ctx.fillText(ch, ox + Math.round((tileW - advance) / 2), PAD + topInset)
  })

  for (let w = 0; w < WEIGHTS; w++) {
    for (let b = 0; b < BINS; b++) {
      const idx = strokeBase + w * BINS + b
      const ox = idx * pitch + PAD
      drawStroke(ctx, ox + tileW / 2, PAD + tileH / 2, b, w, tileW)
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  // 1:1 精确取像素，不需要任何过滤
  texture.minFilter = THREE.NearestFilter
  texture.magFilter = THREE.NearestFilter
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.generateMipmaps = false
  texture.needsUpdate = true

  return {
    texture,
    canvas,
    count,
    chars: CHARS,
    charIndex: CHAR_INDEX,
    strokeBase,
    bins: BINS,
    weights: WEIGHTS,
    tileW,
    tileH,
    pad: PAD,
    pitch,
    atlasW,
    atlasH,
    glyphOf: (ch: string) => {
      const idx = CHAR_INDEX.get(ch)
      if (idx !== undefined) return idx
      // 兜底成 0（空格）：宁可这一格空着，也不要随机取到一个别的字。
      // 但真正的原因总是「用到的字没登记进 collectChars」，dev 下必须叫出来。
      if (import.meta.env.DEV && !WARNED.has(ch)) {
        WARNED.add(ch)
        console.warn(`[atlas] 未登记的字符 ${JSON.stringify(ch)}，已兜底成空格`)
      }
      return 0
    },
  }
}
