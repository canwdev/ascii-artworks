// 「自动」模式：按当前日期与时刻挑季节 / 光影。
// 由 App 里的 useNow(30s) 驱动，跨过整点会自己切过去（带 1.5s 渐变）。

import type { LightKey, SeasonKey } from './palette'

export function autoSeasonKey(date: Date = new Date()): SeasonKey {
  const m = date.getMonth() + 1
  if (m >= 3 && m <= 5) return 'spring'
  if (m >= 6 && m <= 8) return 'summer'
  if (m >= 9 && m <= 11) return 'autumn'
  return 'winter'
}

export function autoLightKey(date: Date = new Date()): LightKey {
  const h = date.getHours()
  if (h >= 5 && h < 9) return 'noon' // 清晨
  if (h >= 9 && h < 16) return 'midday' // 午后
  if (h >= 16 && h < 19) return 'pinkdusk' // 晚霞
  if (h >= 19 && h < 21) return 'sunset' // 落日
  return 'night' // 星夜
}

// 手动选光影时，天体用它代表的时刻来定位（自动模式直接用真实时间）
export const LIGHT_HOURS: Record<LightKey, number> = {
  noon: 7,
  midday: 12.5,
  pinkdusk: 17.2,
  sunset: 19.6,
  night: 22.8,
}

const DAY_LIGHTS = new Set<LightKey>(['noon', 'midday', 'pinkdusk', 'sunset'])

export function isDayLight(lightKey: LightKey): boolean {
  return DAY_LIGHTS.has(lightKey)
}

// 真实时间的「小时 + 分钟」，用于太阳 / 月亮在天空弧线上的位置
export function clockHour(date: Date = new Date()): number {
  return date.getHours() + date.getMinutes() / 60
}
