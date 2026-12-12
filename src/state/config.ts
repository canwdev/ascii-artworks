// 全部设置用 vueuse 的 useStorage 以「一个对象」持久化。
// 旧版（v1）是分散的 seasonKey / lightKey 字段，这里做一次性迁移。

import { useStorage } from '@vueuse/core'
import type { LightKey, SeasonKey } from './palette'

const STORAGE_KEY = 'anemoi.config.v2'
const LEGACY_KEY = 'ascii_wheat_wallpaper_config_v1'

export type SeasonSetting = 'auto' | SeasonKey
export type LightSetting = 'auto' | 'manual' | LightKey
export type CelestialMode = 'auto' | 'sun' | 'moon' | 'off'

export interface Pos {
  x: number
  y: number
}

export interface Settings {
  season: SeasonSetting // auto | spring | summer | autumn | winter
  light: LightSetting // auto（跟真实时间）| manual（滑块调时刻）| 五个固定挡位
  hour: number // 手动模式下的时刻（0..24 小数）
  windSpeed: number
  waveAmp: number
  fontSize: number
  lens: number // 镜头畸变：0 = 不变形，>0 凹（地平线 ∪）、<0 凸（地平线 ∩）
  paused: boolean
  hidden: boolean
  showTurbine: boolean
  celestial: CelestialMode // auto | sun | moon | off
  fpsCap: number // 0 = 跟随刷新率；其余会吸附到刷新率的整数分之一，节奏才均匀
  maxDpr: number // 绘制缓冲的 DPR 上限：4K + 高缩放下调低最省 GPU
  panelPos: Pos | null // 像素；null 表示默认位置（右侧贴边、与贴边图标同高）
  fabPos: Pos | null // 像素；null 表示贴右边、距底部 20%
}

export const DEFAULT_SETTINGS: Settings = {
  season: 'auto',
  light: 'auto',
  hour: 17.2,
  windSpeed: 0.5,
  waveAmp: 1.1,
  fontSize: 14,
  lens: 0,
  paused: false,
  hidden: false,
  showTurbine: true,
  celestial: 'auto',
  fpsCap: 0,
  maxDpr: 2,
  panelPos: null,
  fabPos: null,
}

export const settings = useStorage<Settings>(STORAGE_KEY, { ...DEFAULT_SETTINGS }, localStorage, {
  mergeDefaults: true,
})

// 首次运行时，尽量继承原版留下的季节 / 光影 / 滑杆
function migrateLegacy() {
  try {
    if (localStorage.getItem(STORAGE_KEY)) return
    const raw = localStorage.getItem(LEGACY_KEY)
    if (!raw) return
    const old: unknown = JSON.parse(raw)
    if (!old || typeof old !== 'object') return
    const legacy = old as Record<string, unknown>
    const next: Settings = { ...settings.value }
    if (typeof legacy.seasonKey === 'string') next.season = legacy.seasonKey as SeasonSetting
    if (typeof legacy.lightKey === 'string') next.light = legacy.lightKey as LightSetting
    if (typeof legacy.windSpeed === 'number') next.windSpeed = legacy.windSpeed
    if (typeof legacy.waveAmp === 'number') next.waveAmp = legacy.waveAmp
    if (typeof legacy.fontSize === 'number') next.fontSize = legacy.fontSize
    if (typeof legacy.hudHidden === 'boolean') next.hidden = legacy.hudHidden
    settings.value = next
  } catch {
    /* 本地存储损坏时退回默认值 */
  }
}

migrateLegacy()
