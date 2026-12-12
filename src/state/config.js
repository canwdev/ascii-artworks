// 全部设置用 vueuse 的 useStorage 以「一个对象」持久化。
// 旧版（v1）是分散的 seasonKey / lightKey 字段，这里做一次性迁移。

import { useStorage } from '@vueuse/core'

const STORAGE_KEY = 'anemoi.config.v2'
const LEGACY_KEY = 'ascii_wheat_wallpaper_config_v1'

export const DEFAULT_SETTINGS = {
  season: 'auto', // auto | spring | summer | autumn | winter
  light: 'auto', // auto | noon | midday | pinkdusk | sunset | night
  windSpeed: 1.0,
  waveAmp: 1.1,
  fontSize: 14,
  paused: false,
  hidden: false,
  showTurbine: true,
  celestial: 'auto', // auto | sun | moon | off
  panelPos: null, // { x, y } 像素；null 表示默认位置（底部居中）
  fabPos: null, // { x, y } 像素；null 表示贴右边、距底部 20%
}

export const settings = useStorage(STORAGE_KEY, { ...DEFAULT_SETTINGS }, localStorage, {
  mergeDefaults: true,
})

// 首次运行时，尽量继承原版留下的季节 / 光影 / 滑杆
function migrateLegacy() {
  try {
    if (localStorage.getItem(STORAGE_KEY)) return
    const raw = localStorage.getItem(LEGACY_KEY)
    if (!raw) return
    const old = JSON.parse(raw)
    if (!old || typeof old !== 'object') return
    const next = { ...settings.value }
    if (old.seasonKey) next.season = old.seasonKey
    if (old.lightKey) next.light = old.lightKey
    if (typeof old.windSpeed === 'number') next.windSpeed = old.windSpeed
    if (typeof old.waveAmp === 'number') next.waveAmp = old.waveAmp
    if (typeof old.fontSize === 'number') next.fontSize = old.fontSize
    if (typeof old.hudHidden === 'boolean') next.hidden = old.hudHidden
    settings.value = next
  } catch (e) {
    /* 本地存储损坏时退回默认值 */
  }
}

migrateLegacy()
