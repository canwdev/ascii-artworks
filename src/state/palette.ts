// 四季 × 五光位 调色板。数值与原版 anemoi.html 保持一致，
// 只把每个季节的角色表（heads / stalks）单独抽出来供 GPU 图集查表用。

export type RGB = [number, number, number]

export type SeasonKey = 'spring' | 'summer' | 'autumn' | 'winter'
export type LightKey = 'noon' | 'midday' | 'pinkdusk' | 'sunset' | 'night'
export type WeatherType = 'rain' | 'snow' | 'leaves' | 'firefly'

export interface Season {
  label: string
  bgTint: RGB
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
  hillColor: RGB
  wheatShadow: RGB
  wheatBase: RGB
  wheatCrest: RGB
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
  isDay: boolean
}

export const SEASONS: Record<SeasonKey, Season> = {
  spring: {
    label: '春',
    bgTint: [18, 42, 28],
    wheatShadow: [24, 62, 34],
    wheatBase: [86, 174, 96],
    wheatCrest: [204, 246, 148],
    hillColor: [36, 76, 48],
    moteColor: [215, 255, 175],
    weatherColor: [186, 226, 238],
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
    bgTint: [14, 46, 42],
    wheatShadow: [14, 72, 48],
    wheatBase: [46, 164, 94],
    wheatCrest: [198, 245, 92],
    hillColor: [26, 86, 56],
    moteColor: [232, 255, 138],
    weatherColor: [220, 255, 150],
    sparsity: 0.04,
    windMul: 1.05,
    ampMul: 1.08,
    stiffness: 1.0,
    heads: ['I', 'Y', 'W', '*', '"'],
    stalks: ['|', 'I', 'l', '!'],
    weatherType: 'firefly',
    accent: '#6ee7a8',
  },
  autumn: {
    label: '秋',
    bgTint: [34, 20, 12],
    wheatShadow: [78, 44, 14],
    wheatBase: [202, 134, 34],
    wheatCrest: [255, 224, 112],
    hillColor: [72, 42, 20],
    moteColor: [255, 234, 156],
    weatherColor: [235, 124, 52],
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
    bgTint: [18, 26, 38],
    wheatShadow: [36, 48, 66],
    wheatBase: [118, 148, 178],
    wheatCrest: [226, 242, 255],
    hillColor: [48, 64, 84],
    moteColor: [220, 240, 255],
    weatherColor: [232, 244, 255],
    sparsity: 0.34,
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
  noon: {
    label: '清晨',
    skyTop: [68, 128, 206],
    skyMid: [132, 186, 234],
    skyHorizon: [248, 234, 202],
    celestialColor: [255, 250, 222],
    celestialGlow: [255, 236, 172],
    cloudColor: [250, 246, 238],
    starAlpha: 0.0,
    lightBoost: 0.24,
    shadowGlow: 6,
  },
  midday: {
    label: '午后',
    skyTop: [228, 156, 104],
    skyMid: [252, 204, 136],
    skyHorizon: [255, 242, 198],
    celestialColor: [255, 252, 232],
    celestialGlow: [255, 232, 176],
    cloudColor: [255, 250, 238],
    starAlpha: 0.0,
    lightBoost: 0.52,
    shadowGlow: 9,
  },
  pinkdusk: {
    label: '晚霞',
    skyTop: [122, 158, 242],
    skyMid: [255, 154, 196],
    skyHorizon: [255, 212, 188],
    celestialColor: [255, 246, 220],
    celestialGlow: [255, 198, 180],
    cloudColor: [255, 246, 250],
    starAlpha: 0.0,
    lightBoost: 0.36,
    shadowGlow: 8,
  },
  sunset: {
    label: '落日',
    skyTop: [107, 54, 108],
    skyMid: [240, 106, 56],
    skyHorizon: [255, 203, 87],
    celestialColor: [255, 232, 160],
    celestialGlow: [255, 170, 76],
    cloudColor: [255, 214, 156],
    starAlpha: 0.06,
    lightBoost: 0.28,
    shadowGlow: 10,
  },
  night: {
    label: '星夜',
    skyTop: [6, 10, 24],
    skyMid: [14, 26, 58],
    skyHorizon: [29, 51, 94],
    celestialColor: [228, 240, 255],
    celestialGlow: [120, 162, 235],
    cloudColor: [64, 86, 132],
    starAlpha: 0.92,
    lightBoost: -0.22,
    shadowGlow: 12,
  },
}

export const SEASON_KEYS: SeasonKey[] = ['spring', 'summer', 'autumn', 'winter']
export const LIGHT_KEYS: LightKey[] = ['noon', 'midday', 'pinkdusk', 'sunset', 'night']

export type Vec2 = [number, number]

export interface Constellation {
  stars: Vec2[]
  links: [number, number][]
}

// ASCII 星座（归一化天空坐标），与原版一致
export const CONSTELLATIONS: Constellation[] = [
  {
    stars: [[0.14, 0.11], [0.19, 0.14], [0.24, 0.12], [0.28, 0.16], [0.33, 0.14], [0.35, 0.2], [0.29, 0.21]],
    links: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 3]],
  },
  {
    stars: [[0.48, 0.08], [0.53, 0.13], [0.5, 0.19], [0.57, 0.17], [0.61, 0.1]],
    links: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 1]],
  },
]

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

export function cloneSeasonLight(seasonKey: SeasonKey, lightKey: LightKey): Palette {
  const s = SEASONS[seasonKey]
  const l = LIGHTS[lightKey]
  const isDay = l.lightBoost > 0
  const skyTintMix = isDay ? 0.0 : 0.24
  const boostTone: RGB = isDay ? [255, 248, 224] : l.skyTop
  const boostAmt = isDay ? l.lightBoost : 0.18
  return {
    skyTop: mixColor(l.skyTop, s.bgTint, skyTintMix),
    skyMid: mixColor(l.skyMid, s.bgTint, skyTintMix),
    skyHorizon: mixColor(l.skyHorizon, s.bgTint, skyTintMix),
    celestialColor: cloneRGB(l.celestialColor),
    celestialGlow: cloneRGB(l.celestialGlow),
    cloudColor: cloneRGB(l.cloudColor),
    hillColor: mixColor(s.hillColor, l.skyHorizon, isDay ? 0.42 : 0.18),
    wheatShadow: mixColor(s.wheatShadow, isDay ? s.wheatBase : l.skyTop, isDay ? 0.48 : 0.28),
    wheatBase: mixColor(s.wheatBase, boostTone, boostAmt),
    wheatCrest: mixColor(s.wheatCrest, [255, 252, 234], isDay ? 0.42 : 0.18),
    moteColor: cloneRGB(s.moteColor),
    weatherColor: cloneRGB(s.weatherColor),
    sparsity: s.sparsity,
    windMul: s.windMul,
    ampMul: s.ampMul,
    stiffness: s.stiffness,
    lightBoost: l.lightBoost,
    starAlpha: l.starAlpha,
    shadowGlow: l.shadowGlow,
    isDay,
  }
}

const COLOR_KEYS = [
  'skyTop', 'skyMid', 'skyHorizon', 'celestialColor', 'celestialGlow', 'cloudColor',
  'hillColor', 'wheatShadow', 'wheatBase', 'wheatCrest', 'moteColor', 'weatherColor',
] as const satisfies readonly (keyof ColorPalette)[]

const SCALAR_KEYS = [
  'sparsity', 'windMul', 'ampMul', 'stiffness', 'lightBoost', 'starAlpha', 'shadowGlow',
] as const

export function interpolatePalette(fromP: Palette, toP: Palette, rawT: number): Palette {
  const t = smoothstep01(clamp(rawT, 0, 1))
  const out = { isDay: toP.isDay } as Palette
  for (const k of COLOR_KEYS) out[k] = mixColor(fromP[k], toP[k], t)
  for (const k of SCALAR_KEYS) out[k] = lerp(fromP[k], toP[k], t)
  return out
}

// 天空/麦田的 8 段竖直渐变：位置与原版 createLinearGradient 的色标一致
export const STOPS: number[] = [0.0, 0.13, 0.25, 0.33, 0.39, 0.47, 0.64, 1.0]

export function gradientStops(p: Palette): RGB[] {
  const isDay = p.lightBoost > 0
  const bottomTint = isDay ? p.wheatShadow : mixColor(p.wheatShadow, [8, 6, 4], 0.45)
  const midGround = mixColor(p.hillColor, p.wheatShadow, 0.45)
  const sky0 = p.skyTop
  const sky1 = mixColor(p.skyTop, p.skyMid, 0.5)
  const sky2 = p.skyMid
  const sky3 = mixColor(p.skyMid, p.skyHorizon, 0.55)
  const sky4 = p.skyHorizon
  const horBlend = mixColor(p.skyHorizon, isDay ? p.wheatBase : midGround, isDay ? 0.45 : 0.55)
  const fieldMid = isDay ? mixColor(midGround, p.wheatBase, 0.45) : midGround
  const fieldBot = isDay
    ? mixColor(bottomTint, p.wheatBase, 0.25)
    : mixColor(bottomTint, [8, 6, 4], 0.25)
  return [sky0, sky1, sky2, sky3, sky4, horBlend, fieldMid, fieldBot]
}

// CPU 侧同样的渐变求值，给粒子/星点算"压在什么底色上"
export function gradientAt(stops: RGB[], ny: number): RGB {
  const y = clamp(ny, 0, 1)
  for (let i = 0; i < STOPS.length - 1; i++) {
    if (y <= STOPS[i + 1]) {
      const span = STOPS[i + 1] - STOPS[i] || 1
      return mixColor(stops[i], stops[i + 1], (y - STOPS[i]) / span)
    }
  }
  return stops[stops.length - 1]
}
