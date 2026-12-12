// 场景实体（星点、星座、飞鸟、雨雪落叶、萤火、风机）。
// 原版这里每帧要跑几百次 fillText 并开着 shadowBlur；
// 现在只把「哪一格、画哪个字形、什么颜色」摊平成实例数据，一次上传。

import { CONSTELLATIONS, mixColor, gradientAt, clamp } from '../state/palette'
import type { LightKey, RGB } from '../state/palette'
import { isDayLight } from '../state/auto'
import type { CelestialMode } from '../state/config'
import type { EntityUpdateCtx, Grid, RenderCtx } from './types'

const STROKE_BIN = Math.PI / 8
const SYNODIC_DAYS = 29.530588853
const NEW_MOON_MS = Date.UTC(2000, 0, 6, 18, 24)
const DAY_MS = 86_400_000

/** 太阳 / 月亮在天空弧线上的位置（归一化），绘制与打光共用同一份 */
export interface CelestialArc {
  isSun: boolean
  x: number
  y: number
  t: number // 弧线参数 0..1
  height: number // 0..1，离地平线的高度
  visible: boolean // 关掉天体时仍然参与打光，只是不画那一片字形
}

export function celestialArc(
  celestial: CelestialMode,
  lightKey: LightKey,
  hour: number,
): CelestialArc {
  // 关掉天体只是不画它，曝光与柔光得留着：那就按当前光位推断该是谁在天上
  const visible = !!celestial && celestial !== 'off'
  const isSun = visible
    ? celestial === 'sun' || (celestial === 'auto' && isDayLight(lightKey))
    : isDayLight(lightKey)
  // 白天 6:00 起、夜里 18:00 起各自走一条从左到右的弧线
  const rawT = isSun ? (hour - 6) / 12 : ((((hour - 18) % 24) + 24) % 24) / 12
  const t = clamp(rawT, 0, 1)
  const height = Math.sin(Math.PI * t)
  return { isSun, x: 0.1 + 0.8 * t, y: 0.07 + (1 - height) * 0.24, t, height, visible }
}

interface Star {
  x: number
  y: number
  phase: number
  speed: number
  ch: string
}

interface Mote {
  x: number
  y: number
  vx: number
  vy: number
  phase: number
  ch: string
}

interface WeatherBit {
  x: number
  y: number
  speed: number
  phase: number
  ch: string
}

interface Bird {
  x: number
  y: number
  speed: number
  phase: number
}

interface Disturbed {
  x: number
  y: number
  vx: number
  vy: number
  life: number
  ch: string
}

export interface Ripple {
  x: number
  y: number
  radius: number
  speed: number
  strength: number
  life: number
}

export interface Entities {
  init(grid: Grid): void
  update(dt: number, ctx: EntityUpdateCtx): void
  addRipple(nx: number, ny: number, strength?: number): void
  spawnDisturbed(nx: number, ny: number, count: number, windSpeed: number): void
  collectCelestial(ctx: RenderCtx, out: number[]): void
  collectTurbine(ctx: RenderCtx, out: number[]): void
  collectFront(ctx: RenderCtx, out: number[]): void
  ripples: Ripple[]
  readonly turbineAngle: number
}

// 0 = 新月，0.5 = 满月；按真实日期算，不需要额外状态
function moonPhase(date: Date = new Date()): number {
  const p = ((date.getTime() - NEW_MOON_MS) / DAY_MS / SYNODIC_DAYS) % 1
  return p < 0 ? p + 1 : p
}

export function strokeBinForAngle(angleDown: number): number {
  // angleDown: 屏幕坐标（y 向下）里的叶片角度；图集按 y 向上建立
  const norm = ((angleDown % Math.PI) + Math.PI) % Math.PI
  return Math.round((Math.PI - norm) / STROKE_BIN) % 8
}

export function strokeGlyphForAngle(angleDown: number, strokeBase: number, weight = 2): number {
  return strokeBase + weight * 8 + strokeBinForAngle(angleDown)
}

export function createEntities(): Entities {
  const stars: Star[] = []
  const motes: Mote[] = []
  const weather: WeatherBit[] = []
  const birds: Bird[] = [
    { x: -0.08, y: 0.14, speed: 0.045, phase: 0.0 },
    { x: -0.14, y: 0.17, speed: 0.043, phase: 1.4 },
    { x: -0.11, y: 0.12, speed: 0.047, phase: 2.5 },
  ]
  const disturbed: Disturbed[] = []
  const ripples: Ripple[] = []
  let turbineAngle = 0

  function init(grid: Grid) {
    stars.length = 0
    const starCount = Math.max(30, Math.floor(grid.cols * 0.5))
    for (let i = 0; i < starCount; i++) {
      const r = Math.random()
      stars.push({
        x: Math.random(),
        y: Math.random() * 0.34,
        phase: Math.random() * Math.PI * 2,
        speed: 0.9 + Math.random() * 2.2,
        ch: r > 0.72 ? '+' : r > 0.35 ? '*' : '.',
      })
    }

    motes.length = 0
    const moteCount = Math.max(24, Math.floor((grid.cols * grid.rows) / 160))
    for (let i = 0; i < moteCount; i++) {
      motes.push({
        x: Math.random(),
        y: 0.28 + Math.random() * 0.68,
        vx: 0.015 + Math.random() * 0.03,
        vy: (Math.random() - 0.5) * 0.014,
        phase: Math.random() * Math.PI * 2,
        ch: Math.random() > 0.6 ? '*' : '.',
      })
    }

    weather.length = 0
    const weatherCount = Math.max(40, Math.floor((grid.cols * grid.rows) / 95))
    for (let i = 0; i < weatherCount; i++) {
      weather.push({
        x: Math.random(),
        y: Math.random(),
        speed: 0.65 + Math.random() * 0.85,
        phase: Math.random() * Math.PI * 2,
        ch: Math.random() > 0.5 ? '*' : '.',
      })
    }

    disturbed.length = 0
    ripples.length = 0
  }

  function addRipple(nx: number, ny: number, strength?: number) {
    ripples.push({ x: nx, y: ny, radius: 0.01, speed: 0.38, strength: strength || 1, life: 1 })
    if (ripples.length > 8) ripples.shift()
  }

  function spawnDisturbed(nx: number, ny: number, count: number, windSpeed: number) {
    if (ny < 0.34) return
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2
      const spd = 0.03 + Math.random() * 0.09
      disturbed.push({
        x: nx + (Math.random() - 0.5) * 0.03,
        y: ny + (Math.random() - 0.5) * 0.03,
        vx: Math.cos(angle) * spd + windSpeed * 0.04,
        vy: -0.04 - Math.random() * 0.07,
        life: 1,
        ch: Math.random() > 0.45 ? '*' : '.',
      })
    }
    if (disturbed.length > 90) disturbed.splice(0, disturbed.length - 90)
  }

  function update(dt: number, ctx: EntityUpdateCtx) {
    turbineAngle += dt * ctx.windSpeed * ctx.palette.windMul * 2.1

    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i]
      rp.radius += rp.speed * dt
      rp.life -= dt * 0.42
      if (rp.life <= 0) ripples.splice(i, 1)
    }

    const windDrift = ctx.windSpeed * ctx.palette.windMul * 0.035
    for (let i = disturbed.length - 1; i >= 0; i--) {
      const m = disturbed[i]
      m.vx += (windDrift - m.vx) * dt * 1.2
      m.vy += 0.065 * dt
      m.x += m.vx * dt
      m.y += m.vy * dt
      m.life -= dt * 0.42
      if (m.life <= 0 || m.y > 1.02) disturbed.splice(i, 1)
    }

    // 风向：萤火随风漂（负风速 = 向左），两边界都能环绕
    const windDir = ctx.windSpeed < 0 ? -1 : 1
    const windMag = Math.abs(ctx.windSpeed)
    for (const m of motes) {
      m.x += windDir * m.vx * windMag * dt
      m.y += (m.vy + Math.sin(ctx.time * 1.5 + m.phase) * 0.012) * dt
      if (m.x > 1.03) m.x = -0.03
      else if (m.x < -0.03) m.x = 1.03
      if (m.y < 0.24) m.y = 0.96
      if (m.y > 0.98) m.y = 0.26
    }

    const type = ctx.season.weatherType
    for (const wp of weather) {
      if (type === 'rain') {
        wp.x += 0.12 * ctx.windSpeed * dt
        wp.y += 0.65 * wp.speed * dt
      } else if (type === 'snow') {
        wp.x += (0.14 * ctx.windSpeed + Math.sin(ctx.time * 2.2 + wp.phase) * 0.04) * dt
        wp.y += 0.16 * wp.speed * dt
      } else if (type === 'leaves') {
        wp.x += (0.09 * ctx.windSpeed + Math.cos(ctx.time * 1.8 + wp.phase) * 0.03) * dt
        wp.y += 0.11 * wp.speed * dt
      } else {
        wp.x += 0.02 * ctx.windSpeed * dt
        wp.y += Math.sin(ctx.time * 1.4 + wp.phase) * 0.02 * dt
      }
      if (wp.x > 1.04) wp.x = -0.04
      else if (wp.x < -0.04) wp.x = 1.04
      if (wp.y > 1.04) {
        wp.y = -0.04
        wp.x = Math.random()
      }
    }

    for (const b of birds) {
      b.x += b.speed * dt
      b.y += Math.sin(ctx.time * 1.3 + b.phase) * 0.008 * dt
      if (b.x > 1.15) {
        b.x = -0.15 - Math.random() * 0.3
        b.y = 0.08 + Math.random() * 0.18
      }
    }
  }

  function push(out: number[], col: number, row: number, glyph: number, color: RGB, glow: number) {
    out.push(col, row, glyph, color[0] / 255, color[1] / 255, color[2] / 255, glow)
  }

  // 太阳 / 月亮：画在风机之前（叶片压在它上面），按当前时刻落在天空弧线上
  function collectCelestial(ctx: RenderCtx, out: number[]) {
    const { celestial, lightKey, hour, grid, cellW, cellH, w, h, palette, stops, atlasIndex } = ctx
    const arc = celestialArc(celestial, lightKey, hour)
    if (!arc.visible) return

    const isSun = arc.isSun
    const cx = arc.x * grid.cols
    const cy = arc.y * grid.rows
    const radiusPx = Math.max(16, Math.min(w, h) * 0.042)
    const rx = Math.max(1.2, radiusPx / cellW)
    const ry = Math.max(1, radiusPx / cellH)

    const colA = Math.max(0, Math.floor(cx - rx))
    const colB = Math.min(grid.cols - 1, Math.ceil(cx + rx))
    const rowA = Math.max(0, Math.floor(cy - ry))
    const rowB = Math.min(grid.rows - 1, Math.ceil(cy + ry))

    const phase = moonPhase()
    const terminator = Math.cos(phase * Math.PI * 2)
    const waxing = phase <= 0.5

    for (let row = rowA; row <= rowB; row++) {
      for (let col = colA; col <= colB; col++) {
        const u = (col + 0.5 - cx) / rx
        const v = (row + 0.5 - cy) / ry
        const d = Math.hypot(u, v)
        if (d > 1) continue

        if (isSun) {
          // 太阳用轻一点的笔画：星体本身靠柔光托着，颗颗密字会抢掉整片天空的主角
          const ch = d < 0.3 ? '@' : d < 0.6 ? '*' : d < 0.86 ? ':' : '·'
          const tint = mixColor(palette.celestialGlow, palette.celestialColor, 0.3 + (1 - d) * 0.7)
          push(out, col, row, atlasIndex[ch], tint, 0.55)
          continue
        }

        if (waxing ? u > terminator : u < -terminator) {
          const ch = d < 0.28 ? '@' : d < 0.58 ? '*' : d < 0.86 ? ':' : '·'
          const tint = mixColor(palette.celestialGlow, palette.celestialColor, 0.28 + (1 - d) * 0.72)
          push(out, col, row, atlasIndex[ch], tint, 0.55)
        } else {
          // 暗面：只留一层极淡的轮廓，新月时也能看出位置
          const ch = d < 0.78 ? '.' : '·'
          const tint = mixColor(gradientAt(stops, (row + 0.5) / grid.rows), palette.celestialColor, 0.2)
          push(out, col, row, atlasIndex[ch], tint, 0)
        }
      }
    }
  }

  // 风机画在麦田之前（麦子会挡住塔基），所以单独一趟
  function collectTurbine(ctx: RenderCtx, out: number[]) {
    const { grid, cellW, cellH, w, h, palette, atlasIndex } = ctx
    const { cols, rows, horizonRow } = grid
    const isNight = palette.starAlpha > 0.45
    const towerMain: RGB = isNight ? [215, 228, 245] : [255, 255, 255]
    const towerShade: RGB = isNight ? [168, 186, 212] : [232, 238, 244]

    const hubCol = Math.floor(cols * 0.8)
    const baseRow = Math.min(rows - 4, horizonRow + Math.max(4, Math.floor(rows * 0.08)))
    const towerHeight = Math.max(8, Math.floor(rows * 0.26))
    const hubRow = Math.max(4, baseRow - towerHeight)
    const bladeLenPx = Math.max(cellH * 5.5, Math.min(w, h) * 0.145)

    const gMain = atlasIndex['|']
    const gSlash = atlasIndex['/']
    const gBack = atlasIndex['\\']
    const gHub = atlasIndex['@']
    const gTip = atlasIndex['+']

    for (let r = hubRow + 1; r <= baseRow; r++) {
      const frac = (r - hubRow) / Math.max(1, baseRow - hubRow)
      if (frac > 0.84) {
        push(out, hubCol - 1, r, gSlash, towerShade, 0)
        push(out, hubCol, r, gMain, towerMain, 0)
        push(out, hubCol + 1, r, gBack, towerShade, 0)
      } else if (frac > 0.45) {
        push(out, hubCol - 1, r, gMain, towerMain, 0)
        push(out, hubCol, r, gMain, towerMain, 0)
      } else {
        push(out, hubCol, r, gMain, towerMain, 0)
      }
    }

    const hubX = hubCol * cellW + cellW * 0.45
    const hubY = hubRow * cellH + cellH * 0.45
    const stepPx = Math.max(cellW, cellH * 0.65) * 0.72
    const steps = Math.max(6, Math.floor(bladeLenPx / stepPx))

    for (let b = 0; b < 3; b++) {
      const ang = turbineAngle + (b * Math.PI * 2) / 3
      const cosA = Math.cos(ang)
      const sinA = Math.sin(ang)
      const bin = strokeBinForAngle(ang)
      const gBlade = ctx.strokeBase + 2 * 8 + bin
      const gHalo = ctx.strokeBase + 3 * 8 + bin
      for (let i = 1; i <= steps; i++) {
        const dist = (i / steps) * bladeLenPx
        const px = hubX + cosA * dist
        const py = hubY + sinA * dist
        // 取格子中心：格子占 [col, col+1)，所以要用 floor 而不是 round——
        // round 会把整根叶片平均推后半个格子，看上去就是往右下偏。
        const col = Math.floor(px / cellW)
        const row = Math.floor(py / cellH)
        const color = i <= 2 ? towerMain : towerShade
        // 原版用 shadowBlur 给叶片加柔光；这里先铺一层粗笔画当光晕，
        // 再盖一层细的，效果等价但只有一次实例化
        const ny = (row + 0.5) / grid.rows
        push(out, col, row, gHalo, mixColor(gradientAt(ctx.stops, ny), color, 0.28), 0)
        push(out, col, row, i === steps ? gTip : gBlade, color, 1)
      }
    }

    push(out, hubCol, hubRow, gHub, towerMain, 1)
  }

  // 星、星座、鸟、天气、萤火：麦田之后画，永远在最上层
  function collectFront(ctx: RenderCtx, out: number[]) {
    const { grid, palette, stops, atlasIndex, time } = ctx
    const { cols, rows, horizonRow } = grid

    const bgAt = (row: number) => gradientAt(stops, (row + 0.5) / rows)

    if (palette.starAlpha > 0.02) {
      for (const s of stars) {
        const col = Math.floor(s.x * cols)
        const row = Math.floor(s.y * rows)
        if (row >= horizonRow - 2 || row < 0) continue
        const twinkle = 0.45 + 0.55 * Math.sin(time * s.speed + s.phase)
        push(out, col, row, atlasIndex[s.ch], mixColor(bgAt(row), palette.celestialColor, palette.starAlpha * twinkle), 0)
      }

      if (palette.starAlpha > 0.45) {
        for (let k = 0; k < CONSTELLATIONS.length; k++) {
          const con = CONSTELLATIONS[k]
          for (const [ia, ib] of con.links) {
            const a = con.stars[ia]
            const b = con.stars[ib]
            const steps = 6
            for (let s = 1; s < steps; s++) {
              const lx = a[0] + (b[0] - a[0]) * (s / steps)
              const ly = a[1] + (b[1] - a[1]) * (s / steps)
              const col = Math.floor(lx * cols)
              const row = Math.floor(ly * rows)
              push(out, col, row, atlasIndex['·'], mixColor(bgAt(row), palette.celestialGlow, palette.starAlpha * 0.32), 1)
            }
          }
          for (let s = 0; s < con.stars.length; s++) {
            const st = con.stars[s]
            const pulse = 0.65 + 0.35 * Math.sin(time * 2 + s + k)
            const row = Math.floor(st[1] * rows)
            push(
              out,
              Math.floor(st[0] * cols),
              row,
              atlasIndex['*'],
              mixColor(bgAt(row), palette.celestialColor, palette.starAlpha * pulse),
              1,
            )
          }
        }
      }
    }

    for (const b of birds) {
      if (b.x < 0 || b.x > 1) continue
      const flap = Math.sin(time * 7.5 + b.phase) > 0 ? 'v' : 'w'
      const row = Math.floor(b.y * rows)
      push(out, Math.floor(b.x * cols), row, atlasIndex[flap], mixColor(bgAt(row), palette.cloudColor, 0.75), 0)
    }

    const type = ctx.season.weatherType
    if (type !== 'firefly') {
      for (let i = 0; i < weather.length; i++) {
        const wp = weather[i]
        let ch = '.'
        let alpha = 0.75
        if (type === 'rain') {
          ch = '/'
          alpha = 0.45
        } else if (type === 'leaves') {
          ch = i % 2 === 0 ? '~' : 'c'
          alpha = 0.82
        } else if (type === 'snow') {
          ch = wp.ch
          alpha = 0.85
        }
        const col = Math.floor(wp.x * cols)
        const row = Math.floor(wp.y * rows)
        if (row < 0 || row >= rows) continue
        push(out, col, row, atlasIndex[ch], mixColor(bgAt(row), palette.weatherColor, alpha), 0)
      }
    }

    for (const m of motes) {
      const pulse = 0.45 + 0.55 * Math.sin(time * 2.6 + m.phase)
      const col = Math.floor(m.x * cols)
      const row = Math.floor(m.y * rows)
      if (row < 0 || row >= rows) continue
      push(out, col, row, atlasIndex[m.ch], mixColor(bgAt(row), palette.moteColor, pulse * 0.9), 1)
    }

    for (const dm of disturbed) {
      const col = Math.floor(dm.x * cols)
      const row = Math.floor(dm.y * rows)
      if (row < 0 || row >= rows) continue
      push(out, col, row, atlasIndex[dm.ch], mixColor(bgAt(row), palette.moteColor, clamp(dm.life, 0, 1) * 0.95), 1)
    }
  }

  return {
    init,
    update,
    addRipple,
    spawnDisturbed,
    collectCelestial,
    collectTurbine,
    collectFront,
    ripples,
    get turbineAngle() {
      return turbineAngle
    },
  }
}
