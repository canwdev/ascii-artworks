// 四季 × 六光位 调色板。
// 颜色取自参考图的采样（天空上/中/地平线、麦田远/中/近），
// 目标是那种「高调、通透、地平线发光」的动画电影氛围：
//   · 天空整体更亮、更低饱和，靠地平线光带拉开层次；
//   · 麦田按纵深压暗（远处受光、近处进阴影），不再是一整片平涂。

import { sunClock } from './solar'
import type { SunTimes } from './solar'

export type RGB = [number, number, number]

export type SeasonKey = 'spring' | 'summer' | 'autumn' | 'winter'
export type LightKey = 'sunrise' | 'noon' | 'midday' | 'pinkdusk' | 'sunset' | 'night'
export type WeatherType = 'rain' | 'snow' | 'leaves' | 'firefly'

export interface Season {
  label: string
  /** 季节色偏：按不同权重混进天空上/中/地平线，让同一个光位也有季节差异 */
  skyTint: RGB
  /** 色偏强度倍率：冬天空更白、夏天更蓝 */
  skyMix: number
  /** 夜里麦田的整体色相（春=青绿、秋=暖褐、冬=月光蓝） */
  nightTint: RGB
  /** 夜里往 nightTint 靠多少：越小越亮 */
  nightMix: number
  /** 田底色的明暗基准：雪地（冬）要让地面明显比草茎亮 */
  groundMix: number
  wheatShadow: RGB
  wheatBase: RGB
  wheatCrest: RGB
  hillColor: RGB
  moteColor: RGB
  weatherColor: RGB
  sparsity: number
  windMul: number
  ampMul: number
  stiffness: number
  heads: string[]
  stalks: string[]
  weatherType: WeatherType
  accent: string
}

export interface Light {
  label: string
  skyTop: RGB
  skyMid: RGB
  skyHorizon: RGB
  celestialColor: RGB
  celestialGlow: RGB
  cloudColor: RGB
  starAlpha: number
  lightBoost: number
  shadowGlow: number
  /** 地平线辉光的颜色（黄昏偏暖、夜空是落日余晖的暖色） */
  glowColor: RGB
  /** 地平线辉光强度（0 = 不发光） */
  glowStrength: number
  /** 麦田受光量：黄金时刻把整片田往穗色上提，白天只有轻微提亮 */
  fieldLift: number
}

/** 季节 × 光位混合后的实际调色板（插值、渐变都基于它） */
export interface Palette extends ColorPalette, PaletteScalars {}

export interface ColorPalette {
  skyTop: RGB
  skyMid: RGB
  skyHorizon: RGB
  celestialColor: RGB
  celestialGlow: RGB
  cloudColor: RGB
  horizonGlow: RGB
  hillColor: RGB
  wheatShadow: RGB
  wheatBase: RGB
  wheatCrest: RGB
  /** 波峰接住的暖光：白天是金光，夜里是月光银 */
  wheatLight: RGB
  moteColor: RGB
  weatherColor: RGB
}

export interface PaletteScalars {
  sparsity: number
  windMul: number
  ampMul: number
  stiffness: number
  lightBoost: number
  starAlpha: number
  shadowGlow: number
  glowStrength: number
  fieldLift: number
  groundMix: number
  /** 0 = 夜景配方、1 = 白天配方（连续）：lightBoost 过零时不会硬切 */
  dayT: number
  isDay: boolean
}

export const SEASONS: Record<SeasonKey, Season> = {
  spring: {
    label: '春',
    skyTint: [150, 216, 230],
    skyMix: 1.0,
    nightTint: [26, 62, 56],
    nightMix: 0.8,
    groundMix: 0.18,
    wheatShadow: [30, 80, 18],
    wheatBase: [98, 186, 48],
    wheatCrest: [202, 244, 96],
    hillColor: [56, 106, 60],
    moteColor: [222, 255, 172],
    weatherColor: [186, 226, 240],
    sparsity: 0.24,
    windMul: 0.72,
    ampMul: 0.78,
    stiffness: 1.0,
    heads: [',', "'", ';', 'v', '*'],
    stalks: ['|', 'l', ';', ','],
    weatherType: 'rain',
    accent: '#8ee08a',
  },
  summer: {
    label: '夏',
    skyTint: [100, 172, 230],
    skyMix: 0.9,
    nightTint: [20, 56, 52],
    nightMix: 0.8,
    groundMix: 0.18,
    wheatShadow: [10, 58, 40],
    wheatBase: [40, 150, 58],
    wheatCrest: [180, 240, 80],
    hillColor: [34, 94, 58],
    moteColor: [238, 255, 154],
    weatherColor: [224, 255, 168],
    sparsity: 0.04,
    windMul: 1.05,
    ampMul: 1.08,
    stiffness: 1.0,
    heads: ['|', 'Y', 'W', '*', '"'],
    stalks: ['|', 'l', '!', ';'],
    weatherType: 'firefly',
    accent: '#6ee7a8',
  },
  autumn: {
    label: '秋',
    skyTint: [240, 204, 150],
    skyMix: 1.1,
    nightTint: [104, 74, 40],
    nightMix: 0.68,
    groundMix: 0.2,
    wheatShadow: [94, 54, 14],
    wheatBase: [228, 146, 36],
    wheatCrest: [255, 222, 104],
    hillColor: [98, 68, 36],
    moteColor: [255, 238, 170],
    weatherColor: [238, 132, 58],
    sparsity: 0.06,
    windMul: 1.18,
    ampMul: 1.25,
    stiffness: 1.0,
    heads: ['#', '$', '%', '*', '@', '"'],
    stalks: ['|', 'l', '!', ';'],
    weatherType: 'leaves',
    accent: '#f4b942',
  },
  winter: {
    label: '冬',
    skyTint: [178, 206, 238],
    skyMix: 0.9,
    nightTint: [126, 152, 186],
    nightMix: 0.48,
    groundMix: 0.5,
    wheatShadow: [64, 86, 120],
    wheatBase: [234, 243, 254],
    wheatCrest: [252, 254, 255],
    hillColor: [52, 72, 64],
    moteColor: [228, 244, 255],
    weatherColor: [236, 246, 255],
    sparsity: 0.24,
    windMul: 1.45,
    ampMul: 0.72,
    stiffness: 1.65,
    heads: ['i', ':', '.', '_', '*'],
    stalks: ['i', ':', '|', '.'],
    weatherType: 'snow',
    accent: '#9ad4ff',
  },
}

export const LIGHTS: Record<LightKey, Light> = {
  sunrise: {
    label: '日出',
    // 天顶还留着一点夜蓝，越靠地平线越暖：太阳刚露头的那几分钟
    skyTop: [48, 86, 166],
    skyMid: [150, 150, 200],
    skyHorizon: [255, 214, 176],
    celestialColor: [255, 246, 226],
    celestialGlow: [255, 196, 140],
    cloudColor: [255, 230, 212],
    // 跟晚霞对称：刚日出时天上还剩一成多的星，往后一小时代就淡完了
    starAlpha: 0.16,
    lightBoost: 0.2,
    shadowGlow: 7,
    glowColor: [255, 214, 176],
    glowStrength: 0.09,
    fieldLift: 0.18,
  },
  noon: {
    label: '清晨',
    skyTop: [40, 110, 190],
    skyMid: [86, 158, 212],
    skyHorizon: [204, 230, 236],
    celestialColor: [255, 250, 240],
    celestialGlow: [255, 233, 184],
    cloudColor: [255, 255, 255],
    starAlpha: 0.0,
    lightBoost: 0.26,
    shadowGlow: 6,
    glowColor: [255, 238, 196],
    glowStrength: 0.05,
    fieldLift: 0.12,
  },
  midday: {
    label: '午后',
    skyTop: [66, 138, 204],
    skyMid: [170, 178, 190],
    skyHorizon: [236, 192, 146],
    celestialColor: [255, 248, 230],
    celestialGlow: [255, 215, 154],
    cloudColor: [255, 245, 226],
    starAlpha: 0.0,
    lightBoost: 0.5,
    shadowGlow: 9,
    glowColor: [255, 214, 158],
    glowStrength: 0.1,
    fieldLift: 0.24,
  },
  pinkdusk: {
    label: '晚霞',
    skyTop: [198, 176, 244],
    skyMid: [246, 176, 226],
    skyHorizon: [255, 222, 212],
    celestialColor: [255, 244, 238],
    celestialGlow: [255, 201, 216],
    cloudColor: [255, 236, 247],
    // 晚霞起天上就开始挂几颗亮星了：0.12 ≈ 一成多的星（其余按亮度排序逐颗放行）
    starAlpha: 0.12,
    lightBoost: 0.36,
    shadowGlow: 8,
    glowColor: [255, 196, 212],
    glowStrength: 0.1,
    fieldLift: 0.38,
  },
  sunset: {
    label: '落日',
    skyTop: [108, 112, 196],
    skyMid: [200, 152, 176],
    skyHorizon: [252, 216, 128],
    celestialColor: [255, 243, 207],
    celestialGlow: [255, 158, 88],
    cloudColor: [255, 222, 188],
    // 落日落在「太阳刚碰到地平线」那一刻，天上只该挂着最亮的那么几颗：
    // 剩下的星留给 落日 → 星夜 这段慢慢亮起来
    starAlpha: 0.24,
    lightBoost: 0.3,
    shadowGlow: 10,
    glowColor: [255, 166, 96],
    glowStrength: 0.14,
    fieldLift: 0.3,
  },
  night: {
    label: '星夜',
    skyTop: [24, 44, 112],
    skyMid: [138, 126, 196],
    skyHorizon: [222, 190, 214],
    celestialColor: [234, 242, 255],
    celestialGlow: [150, 194, 240],
    cloudColor: [150, 165, 210],
    starAlpha: 0.92,
    lightBoost: -0.24,
    shadowGlow: 12,
    glowColor: [255, 220, 196],
    glowStrength: 0.14,
    fieldLift: 0,
  },
}

export const SEASON_KEYS: SeasonKey[] = ['spring', 'summer', 'autumn', 'winter']
/** 按一天的先后排：插值就靠这个顺序（见 lightFrames） */
export const LIGHT_KEYS: LightKey[] = ['sunrise', 'noon', 'midday', 'pinkdusk', 'sunset', 'night']

/**
 * 每个光位落在一天的哪个位置。用「名义时刻」表示：6 = 日出、12 = 正午、18 = 日落，
 * 夜里按同一比例往下铺（极端纬度下按夜长缩放，不会跑过次日的日出）。
 * 真实钟点要配合当天的日出日落算（见 lightFrames），因此冬至的落日是 16:49、夏至是 19:11。
 * 「星夜」例外：它不按比例铺，就钉在天黑透那一刻（见 TWILIGHT / lightFrames）。
 */
export const LIGHT_NOMINAL: Record<LightKey, number> = {
  sunrise: 6, // 日出那一刻
  noon: 7, // 日出后约一小时
  midday: 12.5, // 正午稍过
  pinkdusk: 17.2, // 日落前约一小时
  sunset: 18, // 日落那一刻
  night: 22.8, // 兜底值：星夜不缺名义时刻，由 lightFrames 钉在日落 + TWILIGHT 上
}

/**
 * 日落到「天黑」的时长（小时，含民用暮光）。
 * 星夜就钉在日落 + 这么长，而不是按夜长比例铺到半夜：
 * 冬至日落后要 5 个多小时才轮到星夜的话，19:00 天早黑透了、画面还挂在晚霞上。
 */
export const TWILIGHT = 0.8

export interface LightFrame {
  key: LightKey
  /** 今天这个光位落在真实钟点的哪一刻（0..24） */
  hour: number
}

/**
 * 当天的光位关键帧：把名义时刻换算成今天真实的钟点，按时间排好序。
 *
 * 「星夜」不吃名义时刻（22.8）：它紧跟在日落 + TWILIGHT 后头，也就是天刚黑透那一刻。
 * 后半夜那段长渐变由 frameSegment 压回日出前（见那里的 TWILIGHT）。
 * 排序是给「经度与时区差得远、入夜翻过午夜」的地方兜底——frameSegment 假定末段跨午夜。
 */
export function lightFrames(times: SunTimes): LightFrame[] {
  const frames = LIGHT_KEYS.map<LightFrame>((key) => ({ key, hour: sunClock(LIGHT_NOMINAL[key], times) }))
  const at = (key: LightKey): number => frames.find((f) => f.key === key)?.hour ?? LIGHT_NOMINAL[key]
  // 星夜拿「落日」与「日出」两个关键帧的间距当夜长（它们才是真正落在天边的两个时刻）：
  // 极昼附近光位退回名义时刻，这样算出来的顺序也不会乱。
  const nightLen = (((at('sunrise') - at('sunset')) % 24) + 24) % 24
  for (const f of frames) if (f.key === 'night') f.hour = (at('sunset') + Math.min(TWILIGHT, nightLen / 4)) % 24
  return frames.sort((a, b) => a.hour - b.hour)
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
export const clamp = (v: number, min: number, max: number): number => (v < min ? min : v > max ? max : v)
export const smoothstep01 = (t: number): number => t * t * (3 - 2 * t)

const cloneRGB = (c: RGB): RGB => [c[0], c[1], c[2]]

export function mixColor(c1: RGB, c2: RGB, t: number): RGB {
  const k = clamp(t, 0, 1)
  return [
    Math.round(lerp(c1[0], c2[0], k)),
    Math.round(lerp(c1[1], c2[1], k)),
    Math.round(lerp(c1[2], c2[2], k)),
  ]
}

// 两个光位之间的过渡态：颜色插值、标量线性，标签取近的那一挡
function mixLight(a: Light, b: Light, t: number): Light {
  const m = smoothstep01(clamp(t, 0, 1))
  return {
    label: m < 0.5 ? a.label : b.label,
    skyTop: mixColor(a.skyTop, b.skyTop, m),
    skyMid: mixColor(a.skyMid, b.skyMid, m),
    skyHorizon: mixColor(a.skyHorizon, b.skyHorizon, m),
    celestialColor: mixColor(a.celestialColor, b.celestialColor, m),
    celestialGlow: mixColor(a.celestialGlow, b.celestialGlow, m),
    cloudColor: mixColor(a.cloudColor, b.cloudColor, m),
    glowColor: mixColor(a.glowColor, b.glowColor, m),
    starAlpha: lerp(a.starAlpha, b.starAlpha, m),
    lightBoost: lerp(a.lightBoost, b.lightBoost, m),
    shadowGlow: lerp(a.shadowGlow, b.shadowGlow, m),
    glowStrength: lerp(a.glowStrength, b.glowStrength, m),
    fieldLift: lerp(a.fieldLift, b.fieldLift, m),
  }
}

// 关键帧按当天的真实钟点排成一圈（见 lightFrames），所以这里不再有静态的时刻表

/**
 * 时刻落在哪一段关键帧之间，以及在段内的位置（0..1）；最后一段跨午夜，终点算到次日。
 *
 * 「星夜 → 日出」横跨整个后半夜，但肉眼里天只在日出前一小会儿才亮：
 * 所以那一段的渐变挤在日出前的 TWILIGHT 小时里，剩下大半段是平的（一直是星夜）。
 * 段本身比 TWILIGHT 还短（极昼附近、入夜贴着午夜）时按原比例，免得永远到不了日出。
 */
export function frameSegment(hour: number, frames: LightFrame[]): { a: LightFrame; b: LightFrame; t: number } {
  const h = ((hour % 24) + 24) % 24
  const n = frames.length
  let i = n - 1 // 默认落在「星夜 → 次日日出」这段跨午夜的
  for (let k = 0; k < n - 1; k++) {
    if (h >= frames[k].hour && h < frames[k + 1].hour) {
      i = k
      break
    }
  }
  const a = frames[i]
  const b = frames[(i + 1) % n]
  const bHour = i + 1 < n ? b.hour : b.hour + 24
  const hh = h < a.hour ? h + 24 : h
  const span = bHour - a.hour
  const raw = span > 0 ? (hh - a.hour) / span : 0
  const t =
    b.key === 'sunrise' && span > TWILIGHT
      ? clamp(1 - ((1 - raw) * span) / TWILIGHT, 0, 1)
      : raw
  return { a, b, t }
}

/**
 * 任意时刻的光位：在当天的关键帧之间插值。
 * frames 是今天真实钟点上的光位（见 lightFrames），所以冬至的晚霞真的在 16:20 亮起来。
 */
export function lightAt(hour: number, frames: LightFrame[]): Light {
  const { a, b, t } = frameSegment(hour, frames)
  return mixLight(LIGHTS[a.key], LIGHTS[b.key], t)
}

export function cloneSeasonLight(seasonKey: SeasonKey, light: Light): Palette {
  const s = SEASONS[seasonKey]
  const l = light
  const isDay = l.lightBoost > 0
  // 昼夜不是开关：lightBoost 过零前后用一条连续的 dayT 把昼 / 夜两套配方混起来，
  // 黄昏与黎明才是丝滑的过渡，而不是某一帧“啪”地换一张图
  const dayT = smoothstep01(clamp((l.lightBoost + 0.05) / 0.2, 0, 1))
  const nightT = 1 - dayT
  // 季节色偏只往地平线附近加重：顶部保持该光位的本色，越靠地平线越有季节味
  const k = s.skyMix
  const tintTop = lerp(0.05, 0.08, dayT) * k
  const tintMid = lerp(0.09, 0.14, dayT) * k
  const tintHor = lerp(0.12, 0.18, dayT) * k
  const skyTop = mixColor(l.skyTop, s.skyTint, tintTop)
  const skyMid = mixColor(l.skyMid, s.skyTint, tintMid)
  const skyHorizon = mixColor(l.skyHorizon, s.skyTint, tintHor)
  // 受光的麦色：把季节本色往「被日落/正午光染过的穗色」上提
  const litWheat: RGB = mixColor(s.wheatCrest, [255, 243, 206], 0.45 * dayT)
  // 白天的额外提亮；夜里 lightBoost 为负，这里必须是 0（否则两套配方混合的分界处会跳一下）
  const boostAmt = Math.max(0, l.lightBoost) * 0.4
  return {
    skyTop,
    skyMid,
    skyHorizon,
    celestialColor: cloneRGB(l.celestialColor),
    celestialGlow: cloneRGB(l.celestialGlow),
    cloudColor: mixColor(l.cloudColor, s.skyTint, lerp(0.03, 0.05, dayT)),
    horizonGlow: mixColor(skyHorizon, l.glowColor, 0.6),
    hillColor: mixColor(s.hillColor, skyHorizon, lerp(0.12, 0.16, dayT)),
    // 阴影只往麦色靠一点点：拉大明暗差，近处的田才有纵深
    wheatShadow: mixColor(
      mixColor(s.wheatShadow, mixColor(s.wheatBase, litWheat, 0.4), 0.24),
      mixColor(s.wheatShadow, s.nightTint, s.nightMix * 0.85),
      nightT,
    ),
    wheatBase: mixColor(
      mixColor(mixColor(s.wheatBase, litWheat, l.fieldLift), [255, 246, 220], boostAmt),
      mixColor(mixColor(s.wheatBase, s.nightTint, s.nightMix), l.celestialColor, 0.04),
      nightT,
    ),
    wheatCrest: mixColor(
      mixColor(s.wheatCrest, [255, 252, 238], 0.14),
      mixColor(mixColor(s.wheatCrest, s.nightTint, 0.24), l.celestialColor, 0.14),
      nightT,
    ),
    wheatLight: mixColor(
      mixColor(mixColor(s.wheatCrest, [255, 238, 176], 0.6), l.celestialGlow, 0.25),
      mixColor(mixColor(l.celestialColor, s.nightTint, 0.35), [190, 210, 235], 0.4),
      nightT,
    ),
    moteColor: cloneRGB(s.moteColor),
    weatherColor: cloneRGB(s.weatherColor),
    sparsity: s.sparsity,
    windMul: s.windMul,
    ampMul: s.ampMul,
    stiffness: s.stiffness,
    lightBoost: l.lightBoost,
    starAlpha: l.starAlpha,
    shadowGlow: l.shadowGlow,
    glowStrength: l.glowStrength,
    fieldLift: l.fieldLift * dayT,
    groundMix: s.groundMix,
    dayT,
    isDay,
  }
}

const COLOR_KEYS = [
  'skyTop', 'skyMid', 'skyHorizon', 'celestialColor', 'celestialGlow', 'cloudColor',
  'horizonGlow', 'hillColor', 'wheatShadow', 'wheatBase', 'wheatCrest', 'wheatLight', 'moteColor', 'weatherColor',
] as const satisfies readonly (keyof ColorPalette)[]

const SCALAR_KEYS = [
  'sparsity', 'windMul', 'ampMul', 'stiffness', 'lightBoost', 'starAlpha', 'shadowGlow', 'glowStrength', 'fieldLift', 'groundMix', 'dayT',
] as const

export function interpolatePalette(fromP: Palette, toP: Palette, rawT: number): Palette {
  const t = smoothstep01(clamp(rawT, 0, 1))
  const out = { isDay: toP.isDay } as Palette
  for (const k of COLOR_KEYS) out[k] = mixColor(fromP[k], toP[k], t)
  for (const k of SCALAR_KEYS) out[k] = lerp(fromP[k], toP[k], t)
  return out
}

// 天空/麦田的 8 段竖直渐变：
//   0 ~ .395 天空（越靠地平线越亮），.395 ~ .415 是地平线处的窄过渡（保证天地分界干脆），
//   .415 之后全部是麦田（远 → 近）。原版把麦色一直插值到 .47，会在地平线下拖出一条白雾。
// 这八个位置是「默认地平线」下的样子；地平线可以调，真实位置由
// stopPositions() 按当前地平线整段缩放出来（天空段与田地段各缩各的）。
export const STOPS: number[] = [0.0, 0.13, 0.26, 0.34, 0.395, 0.415, 0.63, 1.0]

/** 默认地平线（黄金分割 0.382，与 framing.GOLDEN_MINOR 一致）：STOPS 就是在这个取值下标定的 */
export const DEFAULT_HORIZON = 0.382

/**
 * 把 STOPS 按当前地平线重新摊开：地平线以上的五段按 `h / 默认值` 缩放，
 * 以下的田地段按剩余高度同比例缩放。地平线 = 默认值时与原表逐项相等。
 */
export function stopPositions(horizon: number): number[] {
  const h = clamp(horizon, 0.06, 0.94)
  const sky = h / DEFAULT_HORIZON
  const field = (1 - h) / (1 - DEFAULT_HORIZON)
  const cut = STOPS[5] * sky
  return [
    STOPS[0] * sky,
    STOPS[1] * sky,
    STOPS[2] * sky,
    STOPS[3] * sky,
    STOPS[4] * sky,
    cut,
    cut + (STOPS[6] - STOPS[5]) * field,
    1,
  ]
}

export function gradientStops(p: Palette): RGB[] {
  const d = clamp(p.dayT, 0, 1)
  const sky0 = p.skyTop
  const sky1 = mixColor(p.skyTop, p.skyMid, 0.55)
  const sky2 = p.skyMid
  const sky3 = mixColor(p.skyMid, p.skyHorizon, 0.5)
  const sky4 = p.skyHorizon
  // 地平线亮带：天空色往辉光色上提，不再直接把麦色混进天空（那样会出脏绿带）
  const horBlend = mixColor(p.skyHorizon, p.horizonGlow, 0.35)
  // 地平线以下是「麦田背后的底色」：远处受光、被雾光冲淡，往近处一路压进阴影
  const litField = mixColor(
    mixColor(p.wheatBase, p.skyMid, 0.4),
    mixColor(p.wheatBase, p.wheatCrest, 0.22),
    d,
  )
  const lift = clamp(p.fieldLift, 0, 0.6)
  const gm = clamp(p.groundMix, 0, 1)
  const farRaw = mixColor(litField, horBlend, lerp(0.55, 0.2, d))
  const midRaw = mixColor(p.wheatShadow, p.wheatBase, lerp(0.34, clamp(gm + 0.44, 0, 1), d))
  const botRaw = mixColor(p.wheatShadow, p.wheatBase, lerp(0.12, gm, d))
  const fieldFar = mixColor(farRaw, p.wheatCrest, lift * 0.25)
  const fieldMid = mixColor(midRaw, p.wheatCrest, lift * 0.4)
  // 近景只沾一点余光：黄金时刻亮的是远处的田，脚下还是暗的
  const fieldBot = mixColor(botRaw, litField, lift * 0.2)
  return [sky0, sky1, sky2, sky3, sky4, fieldFar, fieldMid, fieldBot]
}

// CPU 侧同样的渐变求值，给粒子/星点算"压在什么底色上"
export function gradientAt(stops: RGB[], stopY: readonly number[], ny: number): RGB {
  const y = clamp(ny, 0, 1)
  for (let i = 0; i < stopY.length - 1; i++) {
    if (y <= stopY[i + 1]) {
      const span = stopY[i + 1] - stopY[i] || 1
      return mixColor(stops[i], stops[i + 1], (y - stopY[i]) / span)
    }
  }
  return stops[stops.length - 1]
}
