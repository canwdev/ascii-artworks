// 场景实体（星点、星座、飞鸟、雨雪落叶、萤火、流星、风机、木屋）。
// 原版这里每帧要跑几百次 fillText 并开着 shadowBlur；
// 现在只把「哪一格、画哪个字形、什么颜色」摊平成实例数据，一次上传。
//
// 随机全部走种子化 RNG（random.ts）：同一种子 resize 不会让星点重排，
// 小屏变大屏只是末尾多出几颗；?seed= 可以复现同一屏。

import { mixColor, gradientAt, clamp, smoothstep01, lerp } from '../state/palette'
import type { RGB, WeatherType } from '../state/palette'
import type { CelestialMode } from '../state/config'
import type { SunTimes, MoonState } from '../state/solar'
import { MAX_GLOW_SOURCES } from './types'
import type { EntityUpdateCtx, Grid, RenderCtx } from './types'
import { GOLDEN_MINOR, GOLDEN_TINY } from './framing'
import { TAU, chance, int, range, stream } from './random'
import type { Rng } from './random'
import { MAX_RIPPLES } from './glsl'
import { BINS } from './atlas'
import { skyAt } from './clouds'
import type { CloudField } from './clouds'

// 笔画档宽与图集里的 BINS 必须同一份数据：写死 8 的话，
// 图集多出来的档位永远取不到，叶片会随机落到别的角度上
const STROKE_BIN = Math.PI / BINS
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

/** 人眼亮度（0..1）：判断「这片天够不够黑」用，比三通道平均靠谱 */
const luminance = (c: RGB): number => (c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114) / 255

/**
 * 星点取色：先按 k 往星光色混，再兜一个亮度底。
 * 只混色的话，微亮的天里 k 只有百分之几，混出来就是天色本身——
 * 字形压上去反而比周围的天更暗，看着是一屏脏点。星星必须比它所在的那片天更亮。
 */
function starTint(out: RGB, bg: RGB, base: RGB, k: number): RGB {
  const a = clamp(k, 0, 1)
  const bgLum = luminance(bg)
  // 就地混色：星点最多，这一层别每颗都新建一个数组
  out[0] = bg[0] + (base[0] - bg[0]) * a
  out[1] = bg[1] + (base[1] - bg[1]) * a
  out[2] = bg[2] + (base[2] - bg[2]) * a
  const lift = (bgLum + 0.03 + 0.45 * a - luminance(out)) * 255
  if (lift > 0) {
    out[0] += lift
    out[1] += lift
    out[2] += lift
  }
  return out
}

/** 太阳 / 月亮在天空弧线上的位置（归一化），绘制与打光共用同一份 */
export interface CelestialArc {
  isSun: boolean
  x: number
  y: number
  t: number // 弧线参数 0..1
  height: number // 0..1，离地平线的高度
  visible: boolean // 关掉天体时只是不画那一片字形，打光降为三成（见 engine 的 CELESTIAL_OFF_DIM）
  /** 天体还在自己的弧线上（没落到地平线以下）：见 celestialArc 里的 above */
  above: boolean
  /** 月亮真相位 0..1（太阳恒为 0） */
  phase: number
  /** 被照亮比例 0..1（太阳恒为 1） */
  illum: number
  /** 柔光可见权重：月亮贴近 / 落到地平线以下时平滑收掉（太阳保留余晖，恒为 1） */
  glowK: number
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
  sun: SunTimes,
  moon: MoonState,
  horizon: number = GOLDEN_MINOR,
): CelestialArc {
  // 关掉天体只是不画它，位形还得算（打光仍在，只是淡掉）：那就按当前天色推断该是谁在天上
  const visible = !!celestial && celestial !== 'off'
  const isSun = visible ? celestial === 'sun' || (celestial === 'auto' && isDay) : isDay
  if (!isSun) {
    // 月亮用真天文位置：高度角决定纵向位置与可见性，方位角决定横向位置
    const manual = celestial === 'moon'
    const above = manual ? true : moon.above
    const altRad = moon.altitude * (Math.PI / 180)
    // 手动看月亮时，哪怕此刻在地平线下也让它贴着地平线；auto 就老实藏起来
    const height = above ? clamp(Math.sin(altRad), 0, 1) : 0
    // 方位角 → 屏幕横向：东（90°）在左 0.1、南（180°）居中 0.5、西（270°）在右 0.9
    const off = (((moon.azimuth - 180 + 180) % 360) + 360) % 360 - 180
    const x = clamp(0.5 + (off / 90) * 0.4, 0.04, 0.96)
    const y = horizon * (ARC_TOP + (1 - height) * (ARC_BOTTOM - ARC_TOP))
    // 刚冒头 / 快要落下时柔光平滑收掉（阈值与太阳同一套 −0.833° 折射修正）
    const glowK = manual ? 1 : smoothstep01(clamp((moon.altitude + 0.833) / 3, 0, 1))
    return {
      isSun: false,
      x,
      y,
      t: height,
      height,
      visible,
      above,
      phase: moon.phase,
      illum: moon.illum,
      glowK,
    }
  }
  // 太阳走 [日出, 日落]，按当天的真实长度铺开
  const dayLen = sun.sunset - sun.sunrise
  const rawT = (hour - sun.sunrise) / dayLen
  const t = clamp(rawT, 0, 1)
  const height = Math.sin(Math.PI * t)
  const y = horizon * (ARC_TOP + (1 - height) * (ARC_BOTTOM - ARC_TOP))
  // 弧线走完之后（太阳已经落到地平线以下，但天色还没暗透）：那圈柔光留在天边当余晖，
  // 天体本身不再画——否则画面上会挂一颗永远不落的太阳。
  // 手动指定 sun 时不拦：用户就是要看它。
  const above = celestial === 'auto' ? rawT >= 0 && rawT <= 1 : true
  return { isSun: true, x: 0.1 + 0.8 * t, y, t, height, visible, above, phase: 0, illum: 1, glowK: 1 }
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
  // 田地顶边（归一化纵向位置）：由 init(grid) 按当前地平线写入。
  // 拂过溅起的草粒、田里自发的涟漪都只该发生在田里，界线必须跟着地平线走，
  // 而不是钉在默认构图的 0.34 / 0.44 上。
  let fieldTop = GOLDEN_MINOR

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
    // 地平线那一行就是草行的起点（见 field 顶点着色器的 edgeRow），取格心做界线
    fieldTop = grid.rows > 1 ? clamp((grid.horizonRow + 0.5) / grid.rows, 0, 0.92) : GOLDEN_MINOR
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

  function spawnDisturbed(nx: number, ny: number, count: number, windSpeed: number) {
    // 拂过只在地里溅起碎屑：界线跟着地平线走，天空里不会凭空掉字
    if (ny < fieldTop) return
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * TAU
      const spd = 0.03 + Math.random() * 0.09
      const y = ny + (Math.random() - 0.5) * 0.03
      if (y < fieldTop) continue
      disturbed.push({
        x: nx + (Math.random() - 0.5) * 0.03,
        y,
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
    // 停转 = 不推进角度（叶片冻在当下位置，不是跳回 0）
    if (ctx.turbineSpin) turbineAngle += dt * ctx.windSpeed * ctx.palette.windMul * 2.1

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
    const arc = celestialArc(
      celestial,
      palette.isDay,
      hour,
      ctx.sun,
      ctx.moon,
      grid.horizonRow / grid.rows,
    )
    // 落到地平线以下就只留余晖（柔光还在，见 engine 的 exposure / glow）
    if (!arc.visible || !arc.above) return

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

    const phase = arc.phase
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
  // 左中三联落地窗、右侧圆窗木门 + 门边挂灯、前面一圈木平台，平台直接平接地面（无台阶）。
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

    // 打光：房子跟麦田、风机共用同一个光位。太阳低（黄昏 / 清晨）时木头被染暖，
    // 离天体在屏幕上越近的一格越亮——光位是屏幕上真实的那个点，
    // 不是「画布中线切左右」：天体偏左就左边亮，偏右就右边亮，居中就是正面光。
    const arc = celestialArc(ctx.celestial, palette.isDay, ctx.hour, ctx.sun, ctx.moon, horizonRow / rows)
    const dayT = palette.dayT
    // 月光要按被照亮比例走：新月的方向光该接近没有，满月才有分量
    const celestialLight = arc.isSun ? 1 : arc.glowK * (0.15 + 0.85 * arc.illum)
    const sunUp = arc.visible ? clamp(arc.height, 0, 1) * celestialLight : 0
    // 天体在屏幕上的真实位置（设备无关：CSS 像素）
    const sunPx = arc.visible ? arc.x * w : -w
    const sunPy = arc.visible ? arc.y * h : -h
    // 夜里月光弱一档；关掉天体则完全没有方向光
    const dirK = (arc.visible ? 1 : 0) * (0.4 + 0.6 * dayT) * (0.35 + 0.65 * sunUp)
    const sunWarm = mixColor(palette.celestialGlow, palette.wheatLight, 0.45)
    // 越接近地平线（sunUp 小）越暖；这点暖色到了夜里被 night 项盖掉
    const sunK = 0.32 * dayT * (1 - smoothstep01(clamp((sunUp - 0.35) / 0.55, 0, 1)))

    // 木色不另开调色板字段：以暖木色为底，夜里往天空色里压（月光下的木头偏蓝），
    // 白天从穗色借一点暖——各个光位共用一套推导，不用各写一份。
    const woodHi = mixColor(mixColor([208, 164, 112], palette.wheatCrest, 0.18), sunWarm, sunK)
    const woodMid = mixColor(mixColor([156, 110, 66], palette.skyMid, 0.12 + 0.42 * night), sunWarm, sunK * 0.7)
    const woodDark = mixColor(mixColor([100, 70, 44], palette.skyMid, 0.1 + 0.44 * night), sunWarm, sunK * 0.4)
    const doorInk = mixColor([206, 154, 90], palette.skyHorizon, 0.08 + 0.4 * night)
    const stoneInk = mixColor([184, 180, 176], palette.skyMid, 0.16 + 0.34 * night)
    const snowInk = mixColor([252, 253, 255], palette.skyHorizon, 0.14)
    const glassCold = mixColor([118, 152, 166], palette.skyMid, 0.22 + 0.28 * night)
    const warm = mixColor([255, 206, 136], palette.celestialGlow, 0.32)
    // 天黑到什么程度该点灯：黄昏跟着 dayT 连续亮起来，不是开关。
    // 关了灯（设置里的 houseLights）= 玻璃一直是冷的，房子周围也不出辉光
    const dusk = 1 - smoothstep01(clamp((palette.dayT - 0.1) / 0.42, 0, 1))
    const lit = ctx.houseLights ? dusk : 0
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
    // 平台底边就是地面：门口到麦田之间是平的，不伸台阶到田里
    const deckLowUp = 0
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

    // 底部渐隐：越接近田面，笔画越碎、颜色越往麦色里压。
    // 房子是一点点没进麦子里，而不是拿一条硬边切在田上
    //（木屋画在麦田之后，不画的格子直接透出后面的麦子）。
    // 渐隐区高约两格半，曲线略偏一点点：只在最后一段慢慢没，别把整面墙都吃掉。
    const sinkTop = cellH * (tiny ? 1.8 : 2.6) // 高于这里 = 完全实体
    const sinkBottom = -cellH * 1.2 // 低于这里 = 完全交给麦田
    const sinkInk = mixColor(palette.wheatShadow, palette.skyHorizon, 0.3)

    // 抖动的根：静态噪点 + 一组缓慢起伏的噪点。
    // 后者每秒换 ~2 次并做平滑插值，所以格子是在阈值附近来回渡，
    // 像麦子一阵阵漫上来、不是 60fps 的电视雪花。
    const jPhase = ctx.time * 2.2
    const ji = Math.floor(jPhase)
    const jf = smoothstep01(jPhase - ji)
    const grainAt = (col: number, row: number, seed: number) =>
      hash2(col * 0.37 + seed * 13.7, row * 1.31 + seed * 7.3)
    const grain = (col: number, row: number) => {
      const still = hash2(col * 0.37, row * 1.31)
      const moving = grainAt(col, row, ji) * (1 - jf) + grainAt(col, row, ji + 1) * jf
      return still * 0.55 + moving * 0.45
    }
    const emit = (col: number, row: number, gid: number, color: RGB, glow: number) => {
      const upRow = groundY - (row + 0.5) * cellH
      const solid = clamp((upRow - sinkBottom) / (sinkTop - sinkBottom), 0, 1)
      const cut = Math.pow(1 - solid, 1.45)
      if (cut > 0) {
        // 越靠下越容易被抖没；抖动让渐隐边界一直在轻轻晃动
        if (grain(col, row) < cut) return
        push(out, col, row, gid, mixColor(color, sinkInk, cut * 0.55), glow * (1 - cut))
        return
      }
      push(out, col, row, gid, color, glow)
    }

    for (let row = cropTop; row <= cropBottom; row++) {
      const up = groundY - (row + 0.5) * cellH
      if (up < -cellH * 1.4 || up > chimTopUp + cellH) continue
      for (let col = colA; col <= colB; col++) {
        const lx = (col + 0.5) * cellW - left
        if (lx < -cellW || lx > W + cellW) continue
        const hh = hash2(col * 1.7, row * 0.9)
        // 方向光：按「这一格离天体多远」连续衰减（不是按画布中线分左右）。
        // 竖向压扁一点：太阳大多在天上，屋顶比墙脚亮一档才像顶光。
        // tint 本来就是颜色乘数，打光直接揉进来，不用改每一处 push
        const cellPxX = (col + 0.5) * cellW
        const cellPxY = (row + 0.5) * cellH
        const dSun = Math.hypot((cellPxX - sunPx) / (0.62 * w), ((cellPxY - sunPy) / (0.95 * h)) * 0.85)
        const prox = clamp(1 - dSun, 0, 1) // 1 = 贴着天体，0 = 离得很远
        const sideLit = 1 + (prox - 0.5) * 0.5 * dirK
        const tint = (0.97 + hh * 0.06) * sideLit

        // 冬：墙脚雪堆。先判，压住平台下缘（参考图里雪把房子底边埋了一半）
        if (isWinter) {
          const mound = H * (0.02 + 0.07 * hash2(Math.floor(col / 2) + 3, 9.7))
          if (up < mound) {
            const g = up > mound - cellH * 0.9 ? (hh > 0.45 ? '█' : '▓') : '░'
            emit(col, row, GI(g), scale(mixColor(snowInk, palette.skyHorizon, 0.14 * (1 - up / mound)), tint), 0)
            continue
          }
        }

        // 栏杆：上横杆 + 等距立柱（中间留空，麦田从缝里透过来）
        if (!tiny && up >= deckTopUp && up <= railUp && lx > 0.04 * W && lx < 0.96 * W) {
          const nearTop = railUp - up < cellH * 0.75
          const post = ((lx / (cellW * 2.4)) % 1) < 0.35
          if (nearTop || post) {
            emit(col, row, GI(nearTop ? '█' : '▓'), scale(nearTop ? woodHi : woodDark, tint), 0)
            continue
          }
        }

        // 平台：前沿一条亮边，下面是深一档的裙板
        if (up >= deckLowUp && up < deckTopUp && lx > 0.04 * W && lx < 0.96 * W) {
          const front = deckTopUp - up < cellH * 0.8
          emit(col, row, GI(front ? '█' : '▓'), scale(front ? woodHi : woodMid, tint), 0)
          continue
        }

        // 门灯：门右上方一点暖光，夜里才亮
        if (!tiny && lit > 0.15 && Math.abs(lx - 0.805 * W) < cellW * 0.9 && up > 0.44 * H && up < 0.51 * H) {
          emit(col, row, GI('+'), scale(mixColor(woodHi, warm, lit), 1 + lit * 0.4), lit)
          continue
        }

        // 门：圆窗 + 竖向企口板 + 门框
        if (lx >= doorLx && lx <= doorRx && up >= deckTopUp && up <= doorTopUp) {
          const side = !tiny && Math.min(lx - doorLx, doorRx - lx) < cellW * 0.6
          const top = !tiny && doorTopUp - up < cellH * 0.6
          const round =
            !tiny && Math.hypot(lx - 0.7 * W, up - 0.44 * H) < Math.max(cellW * 0.8, 0.02 * W)
          if (round) {
            emit(col, row, GI('o'), scale(mixColor(glassCold, warm, 0.9 * lit), 1), lit)
          } else if (side || top) {
            emit(col, row, GI('█'), scale(woodDark, tint), 0)
          } else if (tiny) {
            // 小尺度只剩“一扇暖色的门”：白天是深木色，夜里跟着窗一起亮
            emit(col, row, GI('█'), scale(mixColor(doorInk, warm, 0.75 * lit), tint), lit * 0.8)
          } else {
            const seam = ((lx / (cellW * 1.6)) % 1) < 0.3
            emit(col, row, GI(seam ? '▓' : '█'), scale(seam ? woodMid : doorInk, tint), 0)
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
            emit(col, row, GI('█'), scale(woodHi, tint), 0)
          } else if (mullion) {
            emit(col, row, GI('█'), scale(woodHi, tint), 0)
          } else {
            // 一块实心玻璃：上半用轻阴沉天光反光，下半用全块；夜里整片换成暖光
            const reflect = up > (winLowUp + winTopUp) / 2 + (hh - 0.5) * cellH * 2.2
            const gch = reflect ? '▒' : '█'
            const gcol = reflect ? mixColor(glass, palette.skyHorizon, 0.55 * (1 - lit)) : glass
            emit(col, row, GI(gch), scale(gcol, tint), lit * 0.8)
          }
          continue
        }

        // 原木墙：横向一道道的缝（=），檐下压暗一档，两端是原木端头
        if (lx >= wallLx && lx <= wallRx && up >= wallBaseUp && up <= wallTopUp) {
          const corner = !tiny && (lx - wallLx < cellW * 0.8 || wallRx - lx < cellW * 0.8)
          if (corner) {
            emit(col, row, GI('▓'), scale(woodDark, tint), 0)
            continue
          }
          const seam = !tiny && (up - wallBaseUp) % (cellH * 1.55) < cellH * 0.4
          const shade = up > wallTopUp - cellH * 1.2 ? 0.45 : 0
          const base = seam ? woodDark : mixColor(woodMid, woodDark, shade)
          emit(col, row, GI(seam ? '▓' : '█'), scale(base, tint), 0)
          continue
        }

        // 烟囱：只露出屋脊以上的一段（屋脊挡住的属于屋顶），冬天顶上压一道雪
        if (lx >= chimLx && lx <= chimRx && up >= 0.66 * H && up <= chimTopUp) {
          const roofUp = apexUp - ((lx - apexLx) / slopeDx) * slopeUp
          if (up > roofUp + fascia * 0.2) {
            const cap = chimTopUp - up < cellH * 0.7
            if (cap) {
              emit(col, row, GI('█'), scale(isWinter ? snowInk : woodHi, tint), 0)
            } else {
              emit(col, row, GI('▒'), scale(stoneInk, tint), 0)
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
            emit(col, row, GI('█'), scale(isWinter ? snowInk : woodHi, tint), 0)
            continue
          }
          if (sd > edge && sd < edge + cellH * 0.85) {
            // 檐板底面：同一条线往里再补一档，屋顶才不是一根细棍
            emit(col, row, GI('▓'), scale(woodMid, tint), 0)
            continue
          }
          if (isWinter && sd < -edge && sd > -edge - cellH) {
            // 冬天的雪堆在外側，把屋顶轮廓往天空里长一截
            emit(col, row, GI(hh > 0.55 ? '█' : '░'), scale(snowInk, tint), 0)
            continue
          }
        }

        // 檐口横梁：撑起墙外那截外檐
        if (up > slopeY0 - 0.005 * H && up < slopeY0 + 0.05 * H && lx > 0.012 * W && lx < 0.988 * W) {
          const snowCap = isWinter && up > slopeY0 + 0.018 * H
          emit(col, row, GI('█'), scale(snowCap ? snowInk : woodHi, tint), 0)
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
                emit(col, row, GI('▒'), scale(glass, tint), lit * 0.7)
                continue
              }
            }
            emit(col, row, GI('▓'), scale(woodDark, tint), 0)
            continue
          }
        }
      }
    }

    // 烟柱：几何交给合成层按像素软渲染（见 ascii.ts 的 smokeOver），
    // 字形只在烟的边缘补一圈（下面第二段）。
    // 风向是带符号的：风往左吹，整根烟就往左倒，不再是永远右倾。
    const smokeCx = left + chimCx
    const mouthY = groundY - (chimTopUp + H * 0.02)
    const wind = ctx.windSpeed

    // 灯源：光是从**玻璃和门**里出来的，不是一个盖住整面墙的方框——
    // 所以按三联窗 + 木门 + 门灯一盏一盏地给，合成层各自加一圈衰减。
    // 只有真的亮着才有强度：白天 / 关灯时 amount = 0，整段短路
    const paneW = (winRx - winLx) / 3
    const winMidUp = (winLowUp + winTopUp) / 2
    const glows = ctx.glow
    glows.count = 0
    const addLamp = (lxPx: number, upY: number, radius: number) => {
      if (glows.count >= MAX_GLOW_SOURCES) return
      const g = glows.sources[glows.count]
      g.x = (left + lxPx) / w
      g.y = (groundY - upY) / h
      g.r = radius
      glows.count++
    }
    if (lit > 0.02) {
      for (let k = 0; k < 3; k++) {
        const paneCenter = winLx + paneW * (k + 0.5)
        addLamp(paneCenter, winMidUp, Math.max(paneW * 1.5, cellW * 2))
      }
      addLamp((doorLx + doorRx) / 2, (deckTopUp + doorTopUp) / 2, Math.max((doorRx - doorLx) * 1.6, cellW * 2))
      // 门边挂灯：很暖、很小的一颗
      addLamp(0.805 * W, 0.475 * H, Math.max(cellW * 2.2, 0.05 * W))
    }
    glows.amount = lit
    glows.color = mixColor(warm, [255, 236, 198], 0.35)

    // 房子的点击热区：窗 + 门那一整片墙，往四周各留一格
    const glowLx = Math.min(winLx, doorLx)
    const glowRx = Math.max(winRx, doorRx)
    ctx.house.x = (left + glowLx - cellW) / w
    ctx.house.y = (groundY - winTopUp - cellH) / h
    ctx.house.w = (glowRx - glowLx + cellW * 2) / w
    ctx.house.h = (winTopUp - winLowUp + cellH * 2) / h

    // 烟囱热区：屋顶以上那截石烟囱，格子太小时补到两格见方，
    // 否则在高密度下根本点不中（点一下 = 开 / 关冒烟，见 engine.pointerDown）
    const roofUpChim = apexUp - ((chimCx - apexLx) / slopeDx) * slopeUp
    const chimTopPx = groundY - chimTopUp
    const chimBotPx = groundY - Math.min(roofUpChim, 0.66 * H) + cellH * 1.5
    ctx.chimney.x = (left + chimLx - cellW) / w
    ctx.chimney.y = (chimTopPx - cellH) / h
    ctx.chimney.w = Math.max((chimRx - chimLx + cellW * 2) / w, (cellW * 3) / w)
    ctx.chimney.h = Math.max((chimBotPx - chimTopPx + cellH * 2) / h, (cellH * 3) / h)

    // 不冒烟就到这里为止：烟柱和它的字形层都不出
    if (!ctx.showSmoke) return
    const windAbs = Math.min(Math.abs(wind), 1.6)
    const windDir = Math.sign(wind)
    // 风速的三件事（无风时烟是竖直的一根慢团子，大风时是又矮又斜的一缕）：
    //   1. 高度：风越大越矮（被压平）
    //   2. 弯折：无风先竖直再歪，大风贴着烟囱就斜出去
    //   3. 湍流：风越大越碎、摊得越宽、也越淡
    const turb = clamp(windAbs / 1.4, 0, 1)
    const rise = H * (1.2 - 0.42 * windAbs)
    ctx.smoke.x = clamp(smokeCx / w, 0, 1)
    ctx.smoke.y = clamp(mouthY / h, 0, 1)
    ctx.smoke.len = rise / h
    ctx.smoke.drift = (H * (0.09 * windDir + 0.72 * wind)) / w
    ctx.smoke.width = Math.max((H * 0.075 * (1 + 0.35 * turb)) / w, 0.004)
    ctx.smoke.bend = lerp(2.3, 1.25, turb)
    ctx.smoke.turb = turb
    // 夜里烟比天色亮一点才读得出来，白天压暗一档；风一大就被吹薄
    ctx.smoke.density = (0.29 + 0.22 * night) * (1 - 0.3 * turb)
    ctx.smoke.color = mixColor(smokeInk, palette.cloudColor, 0.22 + 0.16 * night)

    // 字形层：和天空的云一个规矩——只在烟的**边缘**撒一圈字，
    // 云芯交给柔和的烟体（整片都撒上字就成了一团脏点）。
    // 这里的值噪声与着色器同一套（同样的包络、同样的相位），
    // 所以字正好长在烟的轮廓上，风一吹软烟和字一起斜过去。
    // 相位直接取 engine 积分好的烟柱噪声相位，避免 time*风速 在换风时瞬移
    const phase = ctx.smokePhase
    const baseX = ctx.smoke.x * w
    const baseY = ctx.smoke.y * h
    const lenPx = Math.max(ctx.smoke.len * h, 1)
    const driftPx = ctx.smoke.drift * w
    const wPx = Math.max(ctx.smoke.width * w, 1)
    const aspectFix = Math.max(w / h / 1.777778, 0.18)
    const smokeTint = ctx.smoke.color
    const bend = ctx.smoke.bend
    const sstep = (e0: number, e1: number, x: number) => smoothstep01(clamp((x - e0) / (e1 - e0), 0, 1))
    const nz = (x: number, y: number) => {
      const xi = Math.floor(x)
      const yi = Math.floor(y)
      const xf = x - xi
      const yf = y - yi
      const u = xf * xf * (3 - 2 * xf)
      const v = yf * yf * (3 - 2 * yf)
      const a = hash2(xi, yi)
      const b = hash2(xi + 1, yi)
      const c = hash2(xi, yi + 1)
      const d = hash2(xi + 1, yi + 1)
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
    }

    const halfSpan = (wPx * 4) / aspectFix + cellW
    const sx0 = Math.min(baseX, baseX + driftPx) - halfSpan
    const sx1 = Math.max(baseX, baseX + driftPx) + halfSpan
    const sy0 = baseY - lenPx * 1.25
    const sy1 = baseY + cellH
    const scA = Math.max(0, Math.floor(sx0 / cellW))
    const scB = Math.min(cols - 1, Math.ceil(sx1 / cellW))
    const srA = Math.max(0, Math.floor(sy0 / cellH))
    const srB = Math.min(rows - 1, Math.ceil(sy1 / cellH))

    for (let row = srA; row <= srB; row++) {
      const py = (row + 0.5) * cellH
      const v = (baseY - py) / lenPx
      if (v <= -0.02 || v >= 1) continue
      const vv = clamp(v, 0, 1)
      const birth = sstep(-0.04, 0.1, v)
      const decay = 1 - sstep(0.42, 1, v)
      const envelope = birth * decay
      if (envelope <= 0.001) continue
      const rowCx = baseX + driftPx * Math.pow(vv, Math.max(bend, 0.6))
      // 半宽（屏幕像素）：着色器里 hx=1 的横向距离（含湍流的吹散加宽）
      const rowHalfW = (wPx * (0.5 + 3.2 * vv) * (1 + 0.4 * turb)) / aspectFix
      const bg = gradientAt(stops, stopY, (row + 0.5) / rows)
      for (let col = scA; col <= scB; col++) {
        const hx = ((col + 0.5) * cellW - rowCx) / rowHalfW
        if (Math.abs(hx) > 2.4) continue
        const nx = hx * (1.45 + 0.55 * turb)
        const ny = vv * 3.2 - phase
        let body = nz(nx, ny) * 0.62 + nz(nx * 2.1 + 5.2, ny * 1.7 + 1.3) * 0.38
        // 与着色器同一条高频细节：大风时边缘起毛
        body = lerp(body, nz(nx * 4.3 + 2.7, ny * 4.3 + 8.1) * 0.6 + body * 0.4, 0.55 * turb)
        // 边缘扰动（与着色器同一条噪声）：大起伏 + 小毛刺，走得比烟本身快
        const wobPhase = phase * 3.4
        const wob =
          nz(vv * 3.6 - wobPhase, ctx.smoke.x * 31 + 4.7) - 0.5 + (nz(vv * 7.4 - wobPhase * 1.6, 11.3) - 0.5) * 0.55
        const edge = Math.abs(hx) + wob * (0.55 + 0.5 * turb)
        const lateral = 1 - sstep(0.25, 1, edge)
        const fray = sstep(0.3, 0.72, body)
        // 中轴保底（同着色器）：柱身中间不许有洞，噪声只咬两侧和顶部
        const core = 1 - sstep(0.12, 0.8, edge)
        const cov = lerp(fray, 1, core) * lateral * envelope
        // 只取边缘那一圈（和天空的云同一条带宽）：烟芯交给柔和烟体
        if (cov < 0.06 || cov > 0.46) continue
        const q = cov / 0.46
        const ch = q < 0.4 ? '·' : q < 0.75 ? '.' : '~'
        push(out, col, row, GI(ch), mixColor(bg, smokeTint, 0.5 + 0.25 * night), 0)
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

    // 风机：横向位置由滑杆决定（默认偏右 0.8——不要挤在中线上，中段留给麦田），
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

    // 点击热区：塔柱 + 轮毂那颗 '@'（轮毂是实心的，点它最有落下感），
    // 叶片不参与——叶片一直在转，抓不住一个固定的落点
    const hubTopPx = (hubRow - 0.5) * cellH
    const towerBotPx = Math.min(rows - 1, baseRow + 1) * cellH
    ctx.turbine.x = (hubCol * cellW - cellW) / w
    ctx.turbine.y = hubTopPx / h
    ctx.turbine.w = (cellW * 3) / w
    ctx.turbine.h = Math.max((towerBotPx - hubTopPx) / h, cellH * 1.5 / h)
  }

  // 星、星座、流星、鸟、天气、萤火：麦田之后画，永远在最上层
  function collectFront(ctx: RenderCtx, out: number[]) {
    const { grid, palette, stops, stopY, atlasIndex, time } = ctx
    const { cols, rows, horizonRow } = grid

    // 天空里的东西（星、鸟、雪、浮尘）都不能只拿竖直渐变当底色：
    // 云会把那一格压亮，月亮周围还有一圈柔光。以前这些小字形按渐变混色，
    // 落进云里 / 柔光里就比背景更暗，看着是一屏脏点。
    // 现在按「这一格天大概有多亮」取色（clouds.ts 是 glsl cloudAt / celestialGlowAt 的镜像）。
    const field: CloudField = ctx.cloud
    const arc = celestialArc(ctx.celestial, palette.isDay, ctx.hour, ctx.sun, ctx.moon, horizonRow / rows)
    const inkColor = scale(palette.cloudColor, 1.05)
    const celestial = { x: arc.x, y: arc.y, amt: ctx.celestialAmt, tint: palette.celestialGlow }
    // 取色的临时缓冲：这一层每帧要问一百来次，别每次都新建数组
    const skyCol: RGB = [0, 0, 0]
    const tint: RGB = [0, 0, 0]
    const skyInfo = { cover: 0, extra: 0 }
    /**
     * 这一格天的近似色（写进 skyCol），顺带带出两个量：
     * cover —— 云有多厚（云是实心的，厚的地方星该被挡住）；
     * extra —— 云 / 天体柔光比「纯天色」多照亮的量（月亮那圈亮斑里星该退场）。
     */
    const sky = (nx: number, ny: number) => {
      const base = gradientAt(stops, stopY, ny)
      skyInfo.cover = skyAt(skyCol, field, base, inkColor, celestial, nx, ny)
      skyInfo.extra = luminance(skyCol) - luminance(base)
      return skyInfo
    }

    /** 天里的小字形取色：从当地天色往目标色混（只会更亮，不会把这一格压暗） */
    const inkAt = (out: RGB, nx: number, ny: number, base: RGB, k: number): RGB => {
      sky(nx, ny)
      const a = clamp(k, 0, 1)
      out[0] = skyCol[0] + (base[0] - skyCol[0]) * a
      out[1] = skyCol[1] + (base[1] - skyCol[1]) * a
      out[2] = skyCol[2] + (base[2] - skyCol[2]) * a
      return out
    }

    if (palette.starAlpha > 0.02) {
      // 这一刻天上挂着几成星：晚霞刚起时只有亮的那几颗，入夜满屏。
      // （starAlpha 按时段连续变化，见 palette 的 LIGHTS / LIGHT_NOMINAL。）
      const lit = palette.starAlpha
      // 「显眼程度」比「有几成星」走得更慢：晚霞时只是天上几个极淡的点，
      // 天色越暗星越亮，入夜才真正压得住场。
      const gain = 0.1 + 0.9 * smoothstep01(lit)

      for (const s of stars) {
        const col = Math.floor(s.x * cols)
        const row = Math.floor(s.y * rows)
        if (row >= horizonRow - 2 || row < 0) continue
        // 亮度排序：phase 本来就是 0..TAU 的均匀随机，直接当“这颗星有多亮”的序位用。
        // 现实里也是亮星先出来：晚霞时只放行排在前面的那一小撮。
        const rank = s.phase / TAU
        if (rank > lit) continue
        const info = sky((col + 0.5) / cols, (row + 0.5) / rows)
        const twinkle = 0.45 + 0.55 * Math.sin(time * s.speed + s.phase)
        const veil = 1 - 0.9 * smoothstep01(clamp((info.cover - 0.3) / 0.45, 0, 1))
        const wash = 1 - smoothstep01(clamp((info.extra - 0.08) / 0.3, 0, 1))
        const k = (1 - 0.45 * rank) * gain * twinkle * veil * wash
        // 太淡的就不画了：一颗看不见的星只是让格子层白多一层实例
        if (k < 0.03) continue
        push(out, col, row, atlasIndex[s.ch], starTint(tint, skyCol, palette.celestialColor, k), 0)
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
              const info = sky(lx, ly)
              if (info.cover > 0.6 || info.extra > 0.34) continue
              push(out, col, row, atlasIndex['·'], starTint(tint, skyCol, palette.celestialGlow, palette.starAlpha * 0.32), 1)
            }
          }
          for (let s = 0; s < con.pts.length; s++) {
            const st = con.pts[s]
            const pulse = 0.65 + 0.35 * Math.sin(time * 2 + s + k)
            const info = sky(st[0], st[1])
            if (info.cover > 0.6 || info.extra > 0.34) continue
            push(
              out,
              Math.floor(st[0] * cols),
              Math.floor(st[1] * rows),
              atlasIndex['*'],
              starTint(tint, skyCol, palette.celestialColor, palette.starAlpha * pulse),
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
            push(out, col, row, ctx.strokeBase + 3 * BINS + bin, inkAt(tint, x, y, headTint, life * 0.85), 1)
            push(out, col, row, atlasIndex['@'], scale(inkAt(tint, x, y, headTint, headA), 1.3), 1)
            continue
          }
          // 尾巴前段留两颗亮子，再往后退成斜线，最后几颗基本只剩一点余光
          const a = life * (1 - (i / trail) * 0.7)
          if (a <= 0.04) continue
          const ch = i < 3 ? '*' : dx > 0 ? '/' : '\\'
          push(out, col, row, atlasIndex[ch], inkAt(tint, x, y, trailTint, a), i < 3 ? 1 : 0)
        }
      }
    }

    for (const b of birds) {
      if (b.x < 0 || b.x > 1) continue
      const flap = Math.sin(time * 7.5 + b.phase) > 0 ? 'v' : 'w'
      const row = Math.floor(b.y * rows)
      push(out, Math.floor(b.x * cols), row, atlasIndex[flap], inkAt(tint, b.x, b.y, palette.cloudColor, 0.75), 0)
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
        push(out, col, row, atlasIndex[ch], inkAt(tint, wp.x, wp.y, palette.weatherColor, alpha), 0)
      }
    }

    for (const m of motes) {
      const pulse = 0.45 + 0.55 * Math.sin(time * 2.6 + m.phase)
      const col = Math.floor(m.x * cols)
      const row = Math.floor(m.y * rows)
      if (row < 0 || row >= rows) continue
      push(out, col, row, atlasIndex[m.ch], inkAt(tint, m.x, m.y, palette.moteColor, pulse * 0.9), 1)
    }

    for (const dm of disturbed) {
      const col = Math.floor(dm.x * cols)
      const row = Math.floor(dm.y * rows)
      // 拖滑杆把地平线抬过草粒时，天上残留的那几颗直接不画
      if (row < 0 || row >= rows || dm.y < fieldTop) continue
      push(out, col, row, atlasIndex[dm.ch], inkAt(tint, dm.x, dm.y, palette.moteColor, clamp(dm.life, 0, 1) * 0.95), 1)
    }
  }

  return {
    setSeed,
    init,
    update,
    addRipple,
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
