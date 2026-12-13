// 场景实体（星点、星座、飞鸟、雨雪落叶、萤火、流星、风机、木屋）。
// 原版这里每帧要跑几百次 fillText 并开着 shadowBlur；
// 现在只把「哪一格、画哪个字形、什么颜色」摊平成实例数据，一次上传。
//
// 随机全部走种子化 RNG（random.ts）：同一种子 resize 不会让星点重排，
// 小屏变大屏只是末尾多出几颗；?seed= 可以复现同一屏。

import { mixColor, gradientAt, clamp, smoothstep01 } from '../state/palette'
import type { RGB, WeatherType } from '../state/palette'
import type { CelestialMode } from '../state/config'
import type { EntityUpdateCtx, Grid, RenderCtx } from './types'
import { GOLDEN_MINOR, GOLDEN_TINY } from './framing'
import { TAU, chance, int, range, stream } from './random'
import type { Rng } from './random'
import { MAX_RIPPLES } from './glsl'
import { BINS } from './atlas'

// 笔画档宽与图集里的 BINS 必须同一份数据：写死 8 的话，
// 图集多出来的档位永远取不到，叶片会随机落到别的角度上
const STROKE_BIN = Math.PI / BINS
const SYNODIC_DAYS = 29.530588853
const NEW_MOON_MS = Date.UTC(2000, 0, 6, 18, 24)
const DAY_MS = 86_400_000
/** 星座只从这一小撮星里长：数量固定，屏幕变大星座也不会变形 */
const CONSTELLATION_POOL = 24
const MAX_METEORS = 3
const MAX_BIRDS = 12

// 天气字符池：每场雨 / 雪 / 落叶在池子里给每颗粒子现抽一个字，
// 而不是整季只有两个字（原来一场雪只有 '*' 和 '.'）。
const WEATHER_CHARS: Record<WeatherType, readonly string[]> = {
  rain: ['/', '|', '\\', '.'],
  snow: ['*', 'o', '+', '.'],
  leaves: ['~', 'c', 'v', '-'],
  firefly: ['.', '*', '+'],
}

/** 把颜色整体提亮：最终的实例色会除以 255，所以 >255 就是「过曝」，在字形边缘能再吃出一点重量 */
const scale = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k]

/** 太阳 / 月亮在天空弧线上的位置（归一化），绘制与打光共用同一份 */
export interface CelestialArc {
  isSun: boolean
  x: number
  y: number
  t: number // 弧线参数 0..1
  height: number // 0..1，离地平线的高度
  visible: boolean // 关掉天体时只是不画那一片字形，打光降为三成（见 engine 的 CELESTIAL_OFF_DIM）
}

// 天体在天空里的纵向范围（占天空高度的比例，从上往下量）：
// 天顶 0.183、贴地平线 0.811。这两个数是按默认地平线 0.382 反推的（0.07 / 0.31），
// 换成比例后地平线一抬，天体就跟着整片天空一起收上去，而不是定在屏幕原处。
const ARC_TOP = 0.07 / GOLDEN_MINOR // ≈ 0.183
const ARC_BOTTOM = 0.31 / GOLDEN_MINOR // ≈ 0.811

export function celestialArc(
  celestial: CelestialMode,
  isDay: boolean,
  hour: number,
  horizon: number = GOLDEN_MINOR,
): CelestialArc {
  // 关掉天体只是不画它，位形还得算（打光仍在，只是淡掉）：那就按当前天色推断该是谁在天上
  const visible = !!celestial && celestial !== 'off'
  const isSun = visible ? celestial === 'sun' || (celestial === 'auto' && isDay) : isDay
  // 白天 6:00 起、夜里 18:00 起各自走一条从左到右的弧线
  const rawT = isSun ? (hour - 6) / 12 : ((((hour - 18) % 24) + 24) % 24) / 12
  const t = clamp(rawT, 0, 1)
  const height = Math.sin(Math.PI * t)
  const y = horizon * (ARC_TOP + (1 - height) * (ARC_BOTTOM - ARC_TOP))
  return { isSun, x: 0.1 + 0.8 * t, y, t, height, visible }
}

interface Star {
  x: number
  y: number
  phase: number
  speed: number
  ch: string
}

interface Constellation {
  pts: [number, number][]
  links: [number, number][]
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
  /** 0..1，渲染时用它去当季字符池里挑字形 */
  r: number
}

interface Bird {
  x: number
  y: number
  speed: number
  phase: number
  /** 1 = 向右飞，-1 = 向左飞 */
  dir: number
}

interface Meteor {
  x: number
  y: number
  vx: number
  vy: number
  life: number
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
  /** 1 → 0；乘 decay 递减，每个环寿命不同 */
  life: number
  decay: number
  /** 环的形态：一次性定死，不随帧变化（否则会闪成噪点） */
  band: number
  ecc: number
  angK: number
  phase: number
}

/** 一屏的「涟漪性格」：带宽 / 椭圆度 / 角向频率 / 扰动强度都由种子定，点在哪儿只是抖一点 */
export interface RipplePersona {
  band: number
  ecc: number
  angK: number
  angleGain: number
}

export interface Entities {
  /** 换一屏，返回这一屏的涟漪性格（着色器里要用 angleGain） */
  setSeed(seed: number): RipplePersona
  init(grid: Grid): void
  update(dt: number, ctx: EntityUpdateCtx): void
  addRipple(nx: number, ny: number, strength?: number, rings?: number): void
  /** 田里自己起的一圈（无人交互时也有动静） */
  spawnAutoRipple(): void
  spawnDisturbed(nx: number, ny: number, count: number, windSpeed: number): void
  /** 放一群鸟飞过（发动机的低频随机事件调它） */
  spawnFlock(): void
  spawnMeteor(): void
  collectCelestial(ctx: RenderCtx, out: number[]): void
  collectHouse(ctx: RenderCtx, out: number[]): void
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
  return Math.round((Math.PI - norm) / STROKE_BIN) % BINS
}

export function strokeGlyphForAngle(angleDown: number, strokeBase: number, weight = 2): number {
  return strokeBase + weight * BINS + strokeBinForAngle(angleDown)
}

/**
 * 星座不再写死坐标：从这一屏自己的星点里挑邻居、连成一棵最近邻树。
 * 于是每一屏的夜空都是新的，而线段仍然短连着短，不会横穿整个天。
 */
function buildConstellations(rng: Rng, pool: Star[]): Constellation[] {
  const out: Constellation[] = []
  if (pool.length < 6) return out
  const used = pool.map(() => false)
  const clusters = int(rng, 1, 2)
  for (let c = 0; c < clusters; c++) {
    let start = -1
    for (let k = 0; k < 8 && start < 0; k++) {
      const i = int(rng, 0, pool.length - 1)
      if (!used[i]) start = i
    }
    if (start < 0) break
    used[start] = true
    const members = [start]
    const want = int(rng, 4, 7)
    const maxD = range(rng, 0.09, 0.16)
    while (members.length < want) {
      const tail = pool[members[members.length - 1]]
      let best = -1
      let bestD = maxD
      for (let j = 0; j < pool.length; j++) {
        if (used[j]) continue
        const d = Math.hypot(pool[j].x - tail.x, pool[j].y - tail.y)
        if (d < bestD) {
          bestD = d
          best = j
        }
      }
      if (best < 0) break
      members.push(best)
      used[best] = true
    }
    if (members.length < 3) continue
    const links: [number, number][] = []
    for (let i = 1; i < members.length; i++) {
      let near = 0
      let nearD = Infinity
      for (let j = 0; j < i; j++) {
        const d = Math.hypot(
          pool[members[i]].x - pool[members[j]].x,
          pool[members[i]].y - pool[members[j]].y,
        )
        if (d < nearD) {
          nearD = d
          near = j
        }
      }
      links.push([near, i])
    }
    out.push({ pts: members.map((i) => [pool[i].x, pool[i].y] as [number, number]), links })
  }
  return out
}

export function createEntities(): Entities {
  let seedValue = 0
  let evRng = stream(0, 'events')
  const stars: Star[] = []
  let constellations: Constellation[] = []
  const motes: Mote[] = []
  const weather: WeatherBit[] = []
  const birds: Bird[] = []
  const meteors: Meteor[] = []
  const disturbed: Disturbed[] = []
  const ripples: Ripple[] = []
  let turbineAngle = 0
  let persona: RipplePersona = { band: 0.09, ecc: 0.72, angK: 3.2, angleGain: 0.22 }

  /** 换一屏：种子决定星、云以外的全部实体，叶片初相也重来一次 */
  function setSeed(seed: number): RipplePersona {
    seedValue = seed >>> 0
    evRng = stream(seedValue, 'events')
    turbineAngle = range(stream(seedValue, 'turbine'), 0, TAU)
    const ripRng = stream(seedValue, 'ripples')
    persona = {
      band: range(ripRng, 0.06, 0.11),
      ecc: range(ripRng, 0.66, 0.82),
      angK: range(ripRng, 2.2, 5.5),
      angleGain: range(ripRng, 0.16, 0.32),
    }
    birds.length = 0
    meteors.length = 0
    return persona
  }

  function init(grid: Grid) {
    // 星点：位置全在 [0,1)，同种子下先前的星不动，屏幕变大只是末尾多几颗
    const starRng = stream(seedValue, 'stars')
    stars.length = 0
    const starCount = Math.max(30, Math.floor(grid.cols * 0.5))
    for (let i = 0; i < starCount; i++) {
      const r = starRng()
      const x = starRng()
      const y = starRng() * 0.34
      const phase = starRng() * TAU
      const speed = 0.9 + starRng() * 2.2
      stars.push({ x, y, phase, speed, ch: r > 0.8 ? '+' : r > 0.45 ? '*' : '.' })
    }
    // 星座从高处的星里长：太靠地平线的星会与山脊、风机线条混在一起，读不成星座
    const high = stars.filter((s) => s.y < 0.26)
    constellations = buildConstellations(
      stream(seedValue, 'constellations'),
      high.slice(0, Math.min(high.length, CONSTELLATION_POOL)),
    )

    // 萤火成团：2~4 个小群 + 少量散点，比均匀撒点更像「几只几只地亮」
    const moteRng = stream(seedValue, 'motes')
    motes.length = 0
    const clumps = int(moteRng, 2, 4)
    const centers: [number, number][] = []
    for (let c = 0; c < clumps; c++) centers.push([moteRng(), 0.32 + moteRng() * 0.58])
    const moteCount = Math.max(24, Math.floor((grid.cols * grid.rows) / 160))
    for (let i = 0; i < moteCount; i++) {
      const center = centers[i % clumps]
      const stray = chance(moteRng, 0.22)
      const spread = stray ? 0.6 : range(moteRng, 0.04, 0.09)
      const x = stray ? moteRng() : clamp(center[0] + (moteRng() - 0.5) * 2 * spread, 0.02, 0.98)
      const y = stray ? range(moteRng, 0.3, 0.96) : clamp(center[1] + (moteRng() - 0.5) * 1.4 * spread, 0.28, 0.96)
      motes.push({
        x,
        y,
        vx: range(moteRng, 0.015, 0.045),
        vy: range(moteRng, -0.007, 0.007),
        phase: moteRng() * TAU,
        ch: chance(moteRng, 0.4) ? '*' : '.',
      })
    }

    // 天气：密度与静场都随机（冬天的雪可以几乎停），字形在渲染时从当季池里挑
    const weatherRng = stream(seedValue, 'weather')
    weather.length = 0
    const still = chance(weatherRng, 0.12)
    const intensity = still ? range(weatherRng, 0.05, 0.15) : range(weatherRng, 0.45, 1.2)
    const weatherCount = Math.max(8, Math.floor(((grid.cols * grid.rows) / 95) * intensity))
    for (let i = 0; i < weatherCount; i++) {
      weather.push({
        x: weatherRng(),
        y: weatherRng(),
        speed: range(weatherRng, 0.65, 1.5),
        phase: weatherRng() * TAU,
        r: weatherRng(),
      })
    }

    disturbed.length = 0
    ripples.length = 0
  }

  /**
   * 一次点击 = 一串波：1~3 个同心环，外圈更慢、更淡。
   * 落点、带宽、椭圆度、角向相位都在点下时随机一次——
   * 于是同一个位置连点两下，水纹也不会一模一样。
   */
  function addRipple(nx: number, ny: number, strength = 1, rings?: number) {
    // 落点抖半格到一格：点击的坐标是连续的，写字的人不会每次正好点在格心上
    const cx = clamp(nx + (Math.random() - 0.5) * 0.012, 0, 1)
    const cy = clamp(ny + (Math.random() - 0.5) * 0.012, 0, 1)
    const ringCount = rings ?? 1 + Math.floor(Math.random() * 3)
    for (let i = 0; i < ringCount; i++) {
      ripples.push({
        x: cx,
        y: cy,
        // 外圈已经是「先出发的那道波」，出生半径就得往外挪，否则看起来像三个环同时起步
        radius: 0.004 + Math.random() * 0.014 + i * 0.032,
        speed: range(Math.random, 0.22, 0.56) * Math.pow(0.86, i),
        strength: strength * range(Math.random, 0.9, 1.6) * Math.pow(0.6, i),
        decay: range(Math.random, 0.3, 0.55),
        life: 1,
        band: persona.band * range(Math.random, 0.8, 1.2),
        ecc: persona.ecc * range(Math.random, 0.95, 1.05),
        // 角向频率：一半跟屏幕性格、一半当场抖，环才不会每次碎在同一个角度
        angK: persona.angK + range(Math.random, -0.8, 0.8),
        phase: Math.random() * TAU,
      })
    }
    // 槽位有限：多环会挤，直接丢最老的那一圈
    while (ripples.length > MAX_RIPPLES) ripples.shift()
  }

  /** 田里自己起的一圈：位置随机、比点击柔和，只铺 1~2 道波 */
  function spawnAutoRipple() {
    addRipple(range(Math.random, 0.08, 0.92), range(Math.random, 0.44, 0.94), range(Math.random, 0.45, 0.8), int(Math.random, 1, 2))
  }

  function spawnDisturbed(nx: number, ny: number, count: number, windSpeed: number) {
    if (ny < 0.34) return
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * TAU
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

  /** 一群鸟：1~5 只，V 字编队，方向、高度、速度都随机 */
  function spawnFlock() {
    if (birds.length >= MAX_BIRDS) return
    const count = int(evRng, 1, 5)
    const dir = chance(evRng, 0.5) ? 1 : -1
    const y0 = range(evRng, 0.08, 0.23)
    const speed = range(evRng, 0.032, 0.062)
    const spacing = range(evRng, 0.024, 0.045)
    for (let i = 0; i < count; i++) {
      const rank = Math.ceil(i / 2)
      const side = i % 2 === 1 ? 1 : -1
      birds.push({
        x: (dir > 0 ? -0.06 : 1.06) - dir * rank * spacing,
        y: clamp(y0 + rank * 0.018 + side * 0.004, 0.04, 0.3),
        speed,
        phase: range(evRng, 0, TAU),
        dir,
      })
    }
  }

  function spawnMeteor() {
    if (meteors.length >= MAX_METEORS) return
    const dir = chance(evRng, 0.5) ? 1 : -1
    meteors.push({
      x: range(evRng, 0.12, 0.88),
      y: range(evRng, 0.01, 0.12),
      vx: dir * range(evRng, 0.2, 0.32),
      vy: range(evRng, 0.13, 0.24),
      life: 1,
    })
  }

  function update(dt: number, ctx: EntityUpdateCtx) {
    turbineAngle += dt * ctx.windSpeed * ctx.palette.windMul * 2.1

    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i]
      rp.radius += rp.speed * dt
      rp.life -= dt * rp.decay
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

    // 鸟：飞过就散场，下一群由低频随机事件投放（不再固定三只永远在天上）
    for (let i = birds.length - 1; i >= 0; i--) {
      const b = birds[i]
      b.x += b.speed * b.dir * dt
      b.y += Math.sin(ctx.time * 1.3 + b.phase) * 0.008 * dt
      if (b.x < -0.25 || b.x > 1.25) birds.splice(i, 1)
    }

    for (let i = meteors.length - 1; i >= 0; i--) {
      const mt = meteors[i]
      mt.x += mt.vx * dt
      mt.y += mt.vy * dt
      mt.life -= dt * 0.78
      if (mt.life <= 0 || mt.y > 0.5) meteors.splice(i, 1)
    }
  }

  function push(out: number[], col: number, row: number, glyph: number, color: RGB, glow: number) {
    out.push(col, row, glyph, color[0] / 255, color[1] / 255, color[2] / 255, glow)
  }

  // 太阳 / 月亮：画在风机之前（叶片压在它上面），按当前时刻落在天空弧线上
  function collectCelestial(ctx: RenderCtx, out: number[]) {
    const { celestial, hour, grid, cellW, cellH, w, h, palette, stops, atlasIndex } = ctx
    const arc = celestialArc(celestial, palette.isDay, hour, grid.horizonRow / grid.rows)
    if (!arc.visible) return

    const isSun = arc.isSun
    const cx = arc.x * grid.cols
    const cy = arc.y * grid.rows
    // 圆盘半径按屏幕窄边给：竖屏手机上按屏高算会显得比周围那团柔光小一圈。
    // （柔光本身也是按窄边给的，见 glsl 的 narrowUV）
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
          const tint = mixColor(gradientAt(stops, ctx.stopY, (row + 0.5) / grid.rows), palette.celestialColor, 0.2)
          push(out, col, row, atlasIndex[ch], tint, 0)
        }
      }
    }
  }

  // 木屋：一次 2D 推演，把这座房子摊成每格一个实例。
  // 它排在 collectFront 之后（见 engine.render），所以压在麦田、天气、星鸟之上。
  // 参考图 BG702_28 / BG702_30：陡坡屋顶 + 宽外檐、右脊一座石烟囱、
  // 左中三联落地窗、右侧圆窗木门 + 门边挂灯、前面一圈木平台与三级台阶。
  // 冬夏不是两张图：冬天屋顶多一道雪、墙脚多一层雪堆，几何是同一套。
  function collectHouse(ctx: RenderCtx, out: number[]) {
    const { grid, cellW, cellH, w, h, palette, stops, stopY, atlasIndex } = ctx
    const { cols, rows, horizonRow } = grid
    const isWinter = ctx.seasonKey === 'winter'
    const night = 1 - palette.dayT

    const GI = (ch: string) => atlasIndex[ch] ?? 0
    const hash2 = (a: number, b: number) => {
      const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453
      return s - Math.floor(s)
    }

    // 木色不另开调色板字段：以暖木色为底，夜里往天空色里压（月光下的木头偏蓝），
    // 白天从穗色借一点暖——五个光位共用一套推导，不用各写一份。
    const woodHi = mixColor([208, 164, 112], palette.wheatCrest, 0.18)
    const woodMid = mixColor([156, 110, 66], palette.skyMid, 0.12 + 0.42 * night)
    const woodDark = mixColor([100, 70, 44], palette.skyMid, 0.1 + 0.44 * night)
    const doorInk = mixColor([206, 154, 90], palette.skyHorizon, 0.08 + 0.4 * night)
    const stoneInk = mixColor([184, 180, 176], palette.skyMid, 0.16 + 0.34 * night)
    const snowInk = mixColor([252, 253, 255], palette.skyHorizon, 0.14)
    const glassCold = mixColor([118, 152, 166], palette.skyMid, 0.22 + 0.28 * night)
    const warm = mixColor([255, 206, 136], palette.celestialGlow, 0.32)
    // 天黑到什么程度该点灯：黄昏跟着 dayT 连续亮起来，不是开关
    const lit = 1 - smoothstep01(clamp((palette.dayT - 0.1) / 0.42, 0, 1))
    const glass = mixColor(glassCold, warm, 0.82 * lit)
    const smokeInk = mixColor(palette.cloudColor, stoneInk, 0.4 + 0.2 * night)

    // 与风机同一个落地基准：屋基压在地平线下面的田里（比风机提得高一点，
    // 否则平台和台阶整段埋在麦子里，房子看上去是浮着的）
    const baseRow = Math.min(rows - 3, horizonRow + Math.max(3, Math.floor(rows * 0.05)))
    const groundY = (baseRow + 1) * cellH
    // 参考图的比例：通宽 ≈ 2H。
    // 尺寸向远处的风机看齐（叶片长度≈ min(w,h)×0.145）：这是地平线上一座小屋，不是近景建筑。
    // 于是格子配额只有几行，细节得按格子数退化（tiny 分支）。
    const H = Math.min(Math.max(cellH * 4, Math.min(w, h) * 0.13), rows * 0.2 * cellH)
    const W = H * 1.95
    const rowsH = H / cellH
    const tiny = rowsH < 8
    // 小屋只剩几行时，屋顶必须“拉高”才看得出是个坡顶：
    // 近景那套 17° 的宽矮屋顶在 2 行里只是一块横条。
    const eaveUp = H * (tiny ? 0.52 : 0.69)
    const left = clamp(ctx.houseX * cols * cellW - W / 2, 0, Math.max(0, w - W))

    // 一切以「离地高度 up」量，铺格子时再换算成行
    const wallLx = 0.1 * W
    const wallRx = 0.9 * W
    const wallTopUp = eaveUp - 0.02 * H
    const wallBaseUp = 0.09 * H
    const deckTopUp = 0.145 * H
    const deckLowUp = 0.06 * H
    const railUp = 0.3 * H
    const winLx = 0.14 * W
    const winRx = 0.58 * W
    const winLowUp = 0.17 * H
    const winTopUp = eaveUp - 0.07 * H
    const doorLx = 0.62 * W
    const doorRx = 0.76 * W
    const doorTopUp = eaveUp - 0.13 * H
    const chimLx = 0.7 * W
    const chimRx = 0.8 * W
    const chimTopUp = 1.09 * H
    const chimCx = (chimLx + chimRx) / 2

    // 屋顶两条斜边（左右对称）：外沿一道亮边，里面垫一条实檐板
    const apexLx = 0.5 * W
    const apexUp = 0.97 * H
    const slopeA = 0.015 * W
    const slopeY0 = eaveUp
    const slopeDx = apexLx - slopeA
    const slopeUp = apexUp - slopeY0
    const slopeLen = Math.hypot(slopeDx, slopeUp)
    const fascia = Math.max(cellH * (tiny ? 0.5 : 0.85), 0.05 * H)

    const cropTop = Math.max(0, Math.floor((groundY - chimTopUp - H * 1.35) / cellH))
    const cropBottom = Math.min(rows - 1, baseRow + 2)
    const colA = Math.max(0, Math.floor(left / cellW) - 1)
    const colB = Math.min(cols - 1, Math.ceil((left + W) / cellW) + 1)

    for (let row = cropTop; row <= cropBottom; row++) {
      const up = groundY - (row + 0.5) * cellH
      if (up < -cellH * 1.4 || up > chimTopUp + cellH) continue
      for (let col = colA; col <= colB; col++) {
        const lx = (col + 0.5) * cellW - left
        if (lx < -cellW || lx > W + cellW) continue
        const hh = hash2(col * 1.7, row * 0.9)
        const tint = 0.97 + hh * 0.06

        // 冬：墙脚雪堆。先判，压住台阶与平台下缘（参考图里雪把台阶埋了大半）
        if (isWinter) {
          const mound = H * (0.02 + 0.07 * hash2(Math.floor(col / 2) + 3, 9.7))
          if (up < mound) {
            const g = up > mound - cellH * 0.9 ? (hh > 0.45 ? '█' : '▓') : '░'
            push(out, col, row, GI(g), scale(mixColor(snowInk, palette.skyHorizon, 0.14 * (1 - up / mound)), tint), 0)
            continue
          }
        }

        // 台阶：正对大门，三级（最下面一级压在地上，被麦子半掩着）。
        // 屋子小到只有几格时这块根本没有信息量，直接交给下面一行平台。
        if (!tiny && lx >= 0.6 * W && lx <= 0.8 * W && up < deckLowUp && up > -cellH * 1.7) {
          const edge = Math.min(lx - 0.6 * W, 0.8 * W - lx) < cellW * 0.6
          const tread = up > -cellH * 0.2
          push(out, col, row, GI(edge ? '▓' : '█'), scale(edge ? woodDark : tread ? woodHi : woodMid, tint), 0)
          continue
        }

        // 栏杆：上横杆 + 等距立柱（中间留空，麦田从缝里透过来）
        if (!tiny && up >= deckTopUp && up <= railUp && lx > 0.04 * W && lx < 0.96 * W) {
          const nearTop = railUp - up < cellH * 0.75
          const post = ((lx / (cellW * 2.4)) % 1) < 0.35
          if (nearTop || post) {
            push(out, col, row, GI(nearTop ? '█' : '▓'), scale(nearTop ? woodHi : woodDark, tint), 0)
            continue
          }
        }

        // 平台：前沿一条亮边，下面是深一档的裙板
        if (up >= deckLowUp && up < deckTopUp && lx > 0.04 * W && lx < 0.96 * W) {
          const front = deckTopUp - up < cellH * 0.8
          push(out, col, row, GI(front ? '█' : '▓'), scale(front ? woodHi : woodMid, tint), 0)
          continue
        }

        // 门灯：门右上方一点暖光，夜里才亮
        if (!tiny && lit > 0.15 && Math.abs(lx - 0.805 * W) < cellW * 0.9 && up > 0.44 * H && up < 0.51 * H) {
          push(out, col, row, GI('+'), scale(mixColor(woodHi, warm, lit), 1 + lit * 0.4), lit)
          continue
        }

        // 门：圆窗 + 竖向企口板 + 门框
        if (lx >= doorLx && lx <= doorRx && up >= deckTopUp && up <= doorTopUp) {
          const side = !tiny && Math.min(lx - doorLx, doorRx - lx) < cellW * 0.6
          const top = !tiny && doorTopUp - up < cellH * 0.6
          const round =
            !tiny && Math.hypot(lx - 0.7 * W, up - 0.44 * H) < Math.max(cellW * 0.8, 0.02 * W)
          if (round) {
            push(out, col, row, GI('o'), scale(mixColor(glassCold, warm, 0.9 * lit), 1), lit)
          } else if (side || top) {
            push(out, col, row, GI('█'), scale(woodDark, tint), 0)
          } else if (tiny) {
            // 小尺度只剩“一扇暖色的门”：白天是深木色，夜里跟着窗一起亮
            push(out, col, row, GI('█'), scale(mixColor(doorInk, warm, 0.75 * lit), tint), lit * 0.8)
          } else {
            const seam = ((lx / (cellW * 1.6)) % 1) < 0.3
            push(out, col, row, GI(seam ? '▓' : '█'), scale(seam ? woodMid : doorInk, tint), 0)
          }
          continue
        }

        // 落地大窗：三扇，窗框 + 竖档；玻璃上半反天光、下半偏暗，夜里整片换成暖光
        if (lx >= winLx && lx <= winRx && up >= winLowUp && up <= winTopUp) {
          const side = !tiny && Math.min(lx - winLx, winRx - lx) < cellW * 0.7
          const edgeY = !tiny && Math.min(up - winLowUp, winTopUp - up) < cellH * 0.7
          const paneW = (winRx - winLx) / 3
          const panePos = (lx - winLx) / paneW
          const tol = Math.max(0.12, (cellW * 0.6) / paneW)
          const paneCells = (winRx - winLx) / cellW
          const mullion =
            paneCells > 4 &&
            (Math.abs(panePos - 1) < tol || Math.abs(panePos - 2) < tol) &&
            panePos > 0.2 &&
            panePos < 2.8
          if (side || edgeY) {
            push(out, col, row, GI('█'), scale(woodHi, tint), 0)
          } else if (mullion) {
            push(out, col, row, GI('█'), scale(woodHi, tint), 0)
          } else {
            // 一块实心玻璃：上半用轻阴沉天光反光，下半用全块；夜里整片换成暖光
            const reflect = up > (winLowUp + winTopUp) / 2 + (hh - 0.5) * cellH * 2.2
            const gch = reflect ? '▒' : '█'
            const gcol = reflect ? mixColor(glass, palette.skyHorizon, 0.55 * (1 - lit)) : glass
            push(out, col, row, GI(gch), scale(gcol, tint), lit * 0.8)
          }
          continue
        }

        // 原木墙：横向一道道的缝（=），檐下压暗一档，两端是原木端头
        if (lx >= wallLx && lx <= wallRx && up >= wallBaseUp && up <= wallTopUp) {
          const corner = !tiny && (lx - wallLx < cellW * 0.8 || wallRx - lx < cellW * 0.8)
          if (corner) {
            push(out, col, row, GI('▓'), scale(woodDark, tint), 0)
            continue
          }
          const seam = !tiny && (up - wallBaseUp) % (cellH * 1.55) < cellH * 0.4
          const shade = up > wallTopUp - cellH * 1.2 ? 0.45 : 0
          const base = seam ? woodDark : mixColor(woodMid, woodDark, shade)
          push(out, col, row, GI(seam ? '▓' : '█'), scale(base, tint), 0)
          continue
        }

        // 烟囱：只露出屋脊以上的一段（屋脊挡住的属于屋顶），冬天顶上压一道雪
        if (lx >= chimLx && lx <= chimRx && up >= 0.66 * H && up <= chimTopUp) {
          const roofUp = apexUp - ((lx - apexLx) / slopeDx) * slopeUp
          if (up > roofUp + fascia * 0.2) {
            const cap = chimTopUp - up < cellH * 0.7
            if (cap) {
              push(out, col, row, GI('█'), scale(isWinter ? snowInk : woodHi, tint), 0)
            } else {
              push(out, col, row, GI('▒'), scale(stoneInk, tint), 0)
            }
            continue
          }
        }

        // 屋面：外沿一道亮边，里面垫一条实檐板。
        // 取“自己那一侧”的斜边：以前取两条线的最近一条，越过屋脊之后两条线的
        // 延长线会把屋顶边甩到屋脊左右两侧，尖端就长出两块横向的翅膀。
        const useLeft = lx <= apexLx
        const sd = ((useLeft ? lx - slopeA : W - lx - slopeA) * slopeUp - (up - slopeY0) * slopeDx) / slopeLen
        const slopeT = (up - slopeY0) / slopeUp
        if (slopeT > -0.02 && slopeT < 1.0) {
          const edge = Math.max(cellW * 0.42, cellH * 0.26)
          if (Math.abs(sd) < edge) {
            push(out, col, row, GI('█'), scale(isWinter ? snowInk : woodHi, tint), 0)
            continue
          }
          if (sd > edge && sd < edge + cellH * 0.85) {
            // 檐板底面：同一条线往里再补一档，屋顶才不是一根细棍
            push(out, col, row, GI('▓'), scale(woodMid, tint), 0)
            continue
          }
          if (isWinter && sd < -edge && sd > -edge - cellH) {
            // 冬天的雪堆在外側，把屋顶轮廓往天空里长一截
            push(out, col, row, GI(hh > 0.55 ? '█' : '░'), scale(snowInk, tint), 0)
            continue
          }
        }

        // 檐口横梁：撑起墙外那截外檐
        if (up > slopeY0 - 0.005 * H && up < slopeY0 + 0.05 * H && lx > 0.012 * W && lx < 0.988 * W) {
          const snowCap = isWinter && up > slopeY0 + 0.018 * H
          push(out, col, row, GI('█'), scale(snowCap ? snowInk : woodHi, tint), 0)
          continue
        }

        // 山墙：深色木板 + 一列小窗（参考图里屋顶下那排高窗）
        if (slopeT >= 0 && slopeT < 1.03) {
          const bound = slopeA + slopeT * slopeDx
          if (lx > bound && lx < W - bound) {
            if (!tiny && up > eaveUp + (apexUp - eaveUp) * 0.35 && up < eaveUp + (apexUp - eaveUp) * 0.75) {
              const group = (lx - 0.34 * W) / (0.08 * W)
              const gi = Math.floor(group)
              const inner = group - gi
              if (gi >= 0 && gi < 4 && inner > 0.16 && inner < 0.84) {
                push(out, col, row, GI('▒'), scale(glass, tint), lit * 0.7)
                continue
              }
            }
            push(out, col, row, GI('▓'), scale(woodDark, tint), 0)
            continue
          }
        }
      }
    }

    // 烟柱：从烟囱口升起，跟风力一起斜过去，越高越淡，最后化进天空
    const smokeCx = left + chimCx
    const drift = H * (0.12 + 0.7 * clamp(ctx.windSpeed, 0, 1.6))
    const rise = H * 1.25
    for (let i = 0; i < 16; i++) {
      const seed = hash2(i + 1, 3.7)
      const life = (ctx.time * 0.13 + seed) % 1
      const px = smokeCx + drift * life * life + Math.sin(ctx.time * 0.8 + seed * TAU) * cellW * (0.35 + life * 1.6)
      const py = groundY - (chimTopUp + H * 0.02 + life * rise)
      const col = Math.floor(px / cellW)
      const row = Math.floor(py / cellH)
      if (col < 0 || col >= cols || row < 0 || row >= rows) continue
      const bg = gradientAt(stops, stopY, (row + 0.5) / rows)
      const ink = mixColor(smokeInk, bg, life * 0.8)
      const g = life < 0.18 ? 'o' : life < 0.6 ? '.' : '·'
      push(out, col, row, GI(g), scale(ink, 0.92 + (1 - life) * 0.2), 0)
    }
  }

  // 风机画在麦田之前（麦子会挡住塔基），所以单独一趟
  function collectTurbine(ctx: RenderCtx, out: number[]) {
    const { grid, cellW, cellH, w, h, palette, atlasIndex } = ctx
    const { cols, rows, horizonRow } = grid
    const isNight = palette.starAlpha > 0.45
    const towerMain: RGB = isNight ? [215, 228, 245] : [255, 255, 255]
    const towerShade: RGB = isNight ? [168, 186, 212] : [232, 238, 244]

    // 风机：横向位置由滑杆决定（默认黄金分割线，距左侧 61.8%），
    // 轮毂高度也在黄金分割链上（距顶部 23.6%），塔基还是压在地平线下面的田里。
    // 地平线可调后，轮毂改跟地平线保持固定落差（默认构图下仍是 23.6%，塔高不随滑杆变），
    // 否则地平线一抬高，风机就只剩半截。
    const hubCol = Math.round(cols * clamp(ctx.turbineX, 0, 1))
    const baseRow = Math.min(rows - 4, horizonRow + Math.max(4, Math.floor(rows * 0.08)))
    const hubLift = Math.round(rows * (GOLDEN_MINOR - GOLDEN_TINY))
    const hubRow = Math.max(4, Math.min(baseRow - 8, horizonRow - hubLift))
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
      const gBlade = ctx.strokeBase + 2 * BINS + bin
      const gHalo = ctx.strokeBase + 3 * BINS + bin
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
        push(out, col, row, gHalo, mixColor(gradientAt(ctx.stops, ctx.stopY, ny), color, 0.28), 0)
        push(out, col, row, i === steps ? gTip : gBlade, color, 1)
      }
    }

    push(out, hubCol, hubRow, gHub, towerMain, 1)
  }

  // 星、星座、流星、鸟、天气、萤火：麦田之后画，永远在最上层
  function collectFront(ctx: RenderCtx, out: number[]) {
    const { grid, palette, stops, stopY, atlasIndex, time } = ctx
    const { cols, rows, horizonRow } = grid

    const bgAt = (row: number) => gradientAt(stops, stopY, (row + 0.5) / rows)

    if (palette.starAlpha > 0.02) {
      for (const s of stars) {
        const col = Math.floor(s.x * cols)
        const row = Math.floor(s.y * rows)
        if (row >= horizonRow - 2 || row < 0) continue
        const twinkle = 0.45 + 0.55 * Math.sin(time * s.speed + s.phase)
        push(out, col, row, atlasIndex[s.ch], mixColor(bgAt(row), palette.celestialColor, palette.starAlpha * twinkle), 0)
      }

      if (palette.starAlpha > 0.45) {
        for (let k = 0; k < constellations.length; k++) {
          const con = constellations[k]
          for (const [ia, ib] of con.links) {
            const a = con.pts[ia]
            const b = con.pts[ib]
            const steps = 6
            for (let s = 1; s < steps; s++) {
              const lx = a[0] + (b[0] - a[0]) * (s / steps)
              const ly = a[1] + (b[1] - a[1]) * (s / steps)
              const col = Math.floor(lx * cols)
              const row = Math.floor(ly * rows)
              push(out, col, row, atlasIndex['·'], mixColor(bgAt(row), palette.celestialGlow, palette.starAlpha * 0.32), 1)
            }
          }
          for (let s = 0; s < con.pts.length; s++) {
            const st = con.pts[s]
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

      // 流星：一条往速度反方向退的短尾，头一颗最亮、尾巴渐暗。
      // 单独的细笔画在夜空里太容易看丢，所以头部先用粗笔画铺一层光晕，
      // 再盖一颗实心 '@'——和风机叶片柔光是同一个招。
      for (const mt of meteors) {
        const life = clamp(mt.life, 0, 1)
        const len = Math.hypot(mt.vx, mt.vy) || 1
        const dx = mt.vx / len
        const dy = mt.vy / len
        const bin = strokeBinForAngle(Math.atan2(mt.vy, mt.vx))
        const headTint = mixColor(palette.celestialGlow, [255, 255, 255], 0.86)
        const trailTint = mixColor(palette.celestialColor, [255, 255, 255], 0.72)
        const trail = 14
        for (let i = 0; i < trail; i++) {
          const x = mt.x - dx * i * 0.012
          const y = mt.y - dy * i * 0.012
          const col = Math.floor(x * cols)
          const row = Math.floor(y * rows)
          if (row < 0 || row >= horizonRow - 1 || col < 0 || col >= cols) continue
          if (i === 0) {
            const headA = 0.55 + 0.45 * life
            push(out, col, row, ctx.strokeBase + 3 * BINS + bin, mixColor(bgAt(row), headTint, life * 0.85), 1)
            push(out, col, row, atlasIndex['@'], scale(mixColor(bgAt(row), headTint, headA), 1.3), 1)
            continue
          }
          // 尾巴前段留两颗亮子，再往后退成斜线，最后几颗基本只剩一点余光
          const a = life * (1 - (i / trail) * 0.7)
          if (a <= 0.04) continue
          const ch = i < 3 ? '*' : dx > 0 ? '/' : '\\'
          push(out, col, row, atlasIndex[ch], mixColor(bgAt(row), trailTint, a), i < 3 ? 1 : 0)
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
      const pool = WEATHER_CHARS[type]
      let alpha = 0.75
      if (type === 'rain') alpha = 0.45
      else if (type === 'leaves') alpha = 0.82
      else if (type === 'snow') alpha = 0.85
      for (const wp of weather) {
        const ch = pool[Math.min(pool.length - 1, Math.floor(wp.r * pool.length))]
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
    setSeed,
    init,
    update,
    addRipple,
    spawnAutoRipple,
    spawnDisturbed,
    spawnFlock,
    spawnMeteor,
    collectCelestial,
    collectHouse,
    collectTurbine,
    collectFront,
    ripples,
    get turbineAngle() {
      return turbineAngle
    },
  }
}
