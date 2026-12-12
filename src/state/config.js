import { reactive, watch } from 'vue'
import { SEASONS, LIGHTS, clamp } from './palette.js'

const STORAGE_KEY = 'ascii_wheat_wallpaper_config_v1'

export const settings = reactive({
  seasonKey: 'autumn',
  lightKey: 'pinkdusk',
  windSpeed: 1.0,
  waveAmp: 1.1,
  fontSize: 14,
  paused: false,
  hudHidden: false,
})

export function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const cfg = JSON.parse(raw)
    if (cfg && typeof cfg === 'object') {
      if (cfg.seasonKey && SEASONS[cfg.seasonKey]) settings.seasonKey = cfg.seasonKey
      if (cfg.lightKey && LIGHTS[cfg.lightKey]) settings.lightKey = cfg.lightKey
      if (typeof cfg.windSpeed === 'number' && !Number.isNaN(cfg.windSpeed)) {
        settings.windSpeed = clamp(cfg.windSpeed, 0.2, 2.8)
      }
      if (typeof cfg.waveAmp === 'number' && !Number.isNaN(cfg.waveAmp)) {
        settings.waveAmp = clamp(cfg.waveAmp, 0.3, 2.2)
      }
      if (typeof cfg.fontSize === 'number' && !Number.isNaN(cfg.fontSize)) {
        settings.fontSize = Math.round(clamp(cfg.fontSize, 11, 20))
      }
      if (typeof cfg.hudHidden === 'boolean') settings.hudHidden = cfg.hudHidden
    }
  } catch (e) {
    /* 忽略损坏的本地配置 */
  }
}

export function saveConfig() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        seasonKey: settings.seasonKey,
        lightKey: settings.lightKey,
        windSpeed: settings.windSpeed,
        waveAmp: settings.waveAmp,
        fontSize: settings.fontSize,
        hudHidden: settings.hudHidden,
      }),
    )
  } catch (e) {
    /* 隐私模式下写入会失败，忽略 */
  }
}

watch(settings, saveConfig, { deep: true })
