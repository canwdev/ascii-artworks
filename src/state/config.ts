// 全部设置用 vueuse 的 useStorage 以「一个对象」持久化。
// 旧版（v1）是分散的 seasonKey / lightKey 字段，这里做一次性迁移。

import { useStorage } from '@vueuse/core'
import { HOUSE_X, TURBINE_X } from '../render/framing'
import { CRT_TUNING_DEFAULTS } from '../render/crt'
import type { CrtTuning } from '../render/crt'
import type { LightKey, SeasonKey } from './palette'
import { DEFAULT_PLACE } from './solar'

const STORAGE_KEY = 'anemoi.config.v2'
const LEGACY_KEY = 'ascii_wheat_wallpaper_config_v1'

// 帧率上限 / 渲染精度的档位表：combo 下标 → 真实取值。
// 两者都只在网页控制面板里出现（WE 不再声明这两项）。
export const FPS_OPTIONS = [0, 60, 45, 30, 24, 15, 10, 5]
export const DPR_OPTIONS = [0, 2, 1.5, 1.25, 1, 0.75, 0.5]

export type SeasonSetting = 'auto' | SeasonKey
export type LightSetting = 'auto' | 'manual' | LightKey
export type CelestialMode = 'auto' | 'sun' | 'moon' | 'off'

export interface Pos {
  x: number
  y: number
}

export interface Settings {
  season: SeasonSetting // auto | spring | summer | autumn | winter
  light: LightSetting // auto（跟真实时间与当天的日出日落）| manual（滑块调时刻）| 六个固定挡位
  hour: number // 手动模式下的时刻（0..24 小数）
  lat: number // 纬度（正 = 北纬）：日出、日落、正午都按它算
  lon: number // 经度（正 = 东经）：决定太阳正午落在钟点表的哪个时刻
  windSpeed: number
  windAuto: boolean // 自动风：风力 / 风向自己随机（幅度小、换向慢），开着时 windSpeed 只当基准
  waveAmp: number
  fontSize: number // 字符字号（px）：越大格子越少、画面越疏；面板里的「密度」滑杆是反着标度的
  lens: number // 镜头畸变：0 = 不变形，>0 凹（地平线 ∪）、<0 凸（地平线 ∩）
  crt: boolean // CRT 滤镜：桶形畸变 / 色散 / 噪点 / 回扫横纹等，默认关闭
  crtTune: CrtTuning // CRT 详细参数统一收在这个对象里，方便整体移除或升级
  paused: boolean
  hudEnabled: boolean // 是否启用控制面板：关掉 = 面板和贴边齿轮都不存在（WE 属性「启用控制面板」）
  hidden: boolean // 面板当前是否收起成贴边齿轮；网页与 WE 默认都先显示齿轮
  showTurbine: boolean
  turbineSpin: boolean // 风车转不转：点一下风车就切，跟着 settings 持久化
  turbineX: number // 风机横向位置：0 = 最左，1 = 最右；默认偏右（0.8）
  showHouse: boolean
  houseX: number // 木屋横向位置：0 = 最左，1 = 最右；默认偏左（0.17）
  showSmoke: boolean // 烟囱冒不冒烟：点一下烟囱就切，跟着 settings 持久化
  houseLights: boolean // 木屋的灯：关掉 = 夜里也不亮。点一下房子切，跟着 settings 持久化
  horizon: number // 地平线纵向位置：0 = 贴顶（全是田地），1 = 贴底（全是天空）；默认黄金分割 0.382
  celestial: CelestialMode // auto | sun | moon | off
  fpsCap: number // 0 = 跟随刷新率；其余会吸附到刷新率的整数分之一，节奏才均匀。默认 30：壁纸常年挂在后台，没必要跑满刷新率
  maxDpr: number // 绘制缓冲的 DPR 目标：0 = 自动（跟随屏幕、封顶 2，并受设备像素预算约束，见 render/budget.ts）；其余是绝对值
  panelPos: Pos | null // 像素；null 表示默认位置（右侧贴边、与贴边图标同高）
  fabPos: Pos | null // 像素；null 表示贴右边、距底部 20%
}

export const DEFAULT_SETTINGS: Settings = {
  season: 'auto',
  light: 'auto',
  hour: 17.2,
  lat: DEFAULT_PLACE.lat,
  lon: DEFAULT_PLACE.lon,
  windSpeed: 0.5,
  windAuto: true,
  waveAmp: 1.1,
  fontSize: 14,
  lens: 0,
  crt: false,
  crtTune: { ...CRT_TUNING_DEFAULTS },
  paused: false,
  hudEnabled: true,
  hidden: true,
  showTurbine: true,
  turbineSpin: true,
  turbineX: TURBINE_X,
  showHouse: true,
  houseX: HOUSE_X,
  showSmoke: true,
  houseLights: true,
  horizon: 0.382,
  celestial: 'auto',
  fpsCap: 30,
  maxDpr: 0,
  panelPos: null,
  fabPos: null,
}

export const settings = useStorage<Settings>(
  STORAGE_KEY,
  { ...DEFAULT_SETTINGS, crtTune: { ...CRT_TUNING_DEFAULTS } },
  localStorage,
  { mergeDefaults: true },
)

// 旧版本存下来的 crtTune 可能缺字段或带已移除的字段：按当前默认值补齐并清理
function normalizeCrtTune() {
  const raw = settings.value.crtTune as Partial<CrtTuning> | undefined
  const next: CrtTuning = { ...CRT_TUNING_DEFAULTS }
  if (raw) {
    for (const key of Object.keys(next) as (keyof CrtTuning)[]) {
      const value = raw[key]
      if (value !== undefined && typeof value === typeof next[key]) {
        ;(next as unknown as Record<string, unknown>)[key] = value
      }
    }
  }
  settings.value.crtTune = next
}
normalizeCrtTune()

/**
 * 恢复默认设置：保留面板 / 贴边图标的位置与当前的展开状态
 *（重置不应该顺手把面板收起来或挪回默认位置）。
 * 界面上没有按钮了，控制台里用 `__anemoiReset()` 调用。
 */
export function resetSettings() {
  const { panelPos, fabPos, hidden, hudEnabled } = settings.value
  settings.value = {
    ...DEFAULT_SETTINGS,
    crtTune: { ...CRT_TUNING_DEFAULTS },
    panelPos,
    fabPos,
    hidden,
    hudEnabled,
  }
}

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

declare global {
  interface Window {
    /** 控制台里 `__anemoiReset()` 恢复默认设置 */
    __anemoiReset?: () => void
  }
}
