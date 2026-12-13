// Wallpaper Engine 属性桥：WE「属性」面板里的用户属性 → settings。
//
// 只做一件事：把 WE 推过来的值写进 settings，之后全部交给 App.vue 的 watch 链。
// 这样 WE 与浏览器版共用同一条数据通路（settings 是唯一数据源），
// 也不新增任何 localStorage key。属性声明在同目录的 public/project.json。

import { settings, DPR_OPTIONS, FPS_OPTIONS } from './config'
import type { CelestialMode, LightSetting, SeasonSetting } from './config'
import { LIGHT_KEYS, SEASON_KEYS } from './palette'

interface WeProperty {
  value?: unknown
}

type WeProperties = Record<string, WeProperty | undefined>

interface WallpaperPropertyListener {
  applyUserProperties?: (properties: WeProperties) => void
  applyGeneralProperties?: (properties: WeProperties) => void
}

declare global {
  interface Window {
    wallpaperPropertyListener?: WallpaperPropertyListener
    /** 调试用：控制台里看最近一次收到的属性，判断桥到底有没有被调过 */
    __anemoiWallpaper?: { inWallpaperEngine: boolean; lastProperties: WeProperties | null }
  }
}

const debug = {
  inWallpaperEngine: false,
  lastProperties: null as WeProperties | null,
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function toBool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1'
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

function parseSeason(value: unknown): SeasonSetting | null {
  const n = toNumber(value)
  if (n === null) return null
  const i = Math.round(n)
  if (i <= 0) return 'auto'
  return SEASON_KEYS[Math.min(SEASON_KEYS.length, i) - 1] ?? 'auto'
}

function parseLight(value: unknown): LightSetting | null {
  const n = toNumber(value)
  if (n === null) return null
  const i = Math.round(n)
  if (i <= 0) return 'auto'
  if (i >= LIGHT_KEYS.length + 1) return 'manual'
  return LIGHT_KEYS[i - 1] ?? 'auto'
}

/** 一整个属性包 → settings（只覆盖本次真正推送过来的项） */
function apply(properties: WeProperties) {
  // 收到属性 = 确实在 WE 里（无论起点有没有检测到）
  enterWallpaperMode()
  debug.lastProperties = properties
  const next = { ...settings.value }

  next.season = parseSeason(properties.season?.value) ?? next.season
  next.light = parseLight(properties.light?.value) ?? next.light

  const hour = toNumber(properties.hour?.value)
  if (hour !== null) next.hour = clamp(hour, 0, 23.98)

  const wind = toNumber(properties.windSpeed?.value)
  if (wind !== null) next.windSpeed = clamp(wind, -2.8, 2.8)

  const amp = toNumber(properties.waveAmp?.value)
  if (amp !== null) next.waveAmp = clamp(amp, 0.3, 2.2)

  const fontSize = toNumber(properties.fontSize?.value)
  if (fontSize !== null) next.fontSize = clamp(Math.round(fontSize), 11, 20)

  const lens = toNumber(properties.lens?.value)
  if (lens !== null) next.lens = clamp(lens, -0.4, 0.6)

  if (properties.showTurbine) next.showTurbine = toBool(properties.showTurbine.value)

  if (properties.celestial) {
    const on: CelestialMode = toBool(properties.celestial.value) ? 'auto' : 'off'
    next.celestial = on
  }

  if (properties.fpsCap) {
    const i = Math.round(toNumber(properties.fpsCap.value) ?? 0)
    next.fpsCap = FPS_OPTIONS[i] ?? 0
  }

  if (properties.renderScale) {
    const i = Math.round(toNumber(properties.renderScale.value) ?? DPR_OPTIONS.length - 1)
    next.maxDpr = DPR_OPTIONS[i] ?? 0
  }

  // 启用控制面板：只决定面板与贴边齿轮存不存在，不会主动把面板弹出来
  if (properties.hudEnabled) next.hudEnabled = toBool(properties.hudEnabled.value)

  settings.value = next
}

function enterWallpaperMode() {
  debug.inWallpaperEngine = true
  if (document.documentElement.classList.contains('is-wallpaper-engine')) return
  document.documentElement.classList.add('is-wallpaper-engine')
}

/**
 * 是不是跑在 Wallpaper Engine 里。
 * WE 不会替我们创建 `wallpaperPropertyListener`（那是页面自己声明的），
 * 但会注入 `wallpaperRegisterAudioListener` 这类只读接口，UA 里也带标记，都是可靠信号。
 */
function looksLikeWallpaperEngine(): boolean {
  const w = window as unknown as Record<string, unknown>
  if (typeof w.wallpaperRegisterAudioListener === 'function') return true
  if (w.wallpaperPropertyListener) return true
  return /wallpaper\s*engine/i.test(navigator.userAgent)
}

/** 挂上监听。重复调用只会替换用户属性处理器 */
export function installWallpaperBridge() {
  if (typeof window === 'undefined') return

  // 关键：无论什么环境都无条件声明监听对象。
  // WE 只负责在用户改设置时「调用」它，不会帮我们建——早先靠「对象已存在」判断就永远拿不到属性。
  const prev = window.wallpaperPropertyListener
  window.__anemoiWallpaper = debug
  if (looksLikeWallpaperEngine()) enterWallpaperMode()

  window.wallpaperPropertyListener = {
    ...prev,
    applyUserProperties: apply,
    // 少数版本先调这个：同样算「在 WE 里」的可靠信号
    applyGeneralProperties: () => {
      enterWallpaperMode()
    },
  }
}
