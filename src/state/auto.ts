// 「自动」模式：按当前日期与时刻挑季节 / 光影。
// 由 App 里的 useNow(30s) 驱动，时刻是连续的，光影颜色由 lightAt(hour) 一路渐变过去。

import type { LightKey, SeasonKey } from './palette'

export function autoSeasonKey(date: Date = new Date()): SeasonKey {
  const m = date.getMonth() + 1
  if (m >= 3 && m <= 5) return 'spring'
  if (m >= 6 && m <= 8) return 'summer'
  if (m >= 9 && m <= 11) return 'autumn'
  return 'winter'
}

// 只用来给面板上的「自动 · xx」挑一个最接近的挡位名字
export function autoLightKey(date: Date = new Date()): LightKey {
  const h = date.getHours()
  if (h >= 5 && h < 9) return 'noon' // 清晨
  if (h >= 9 && h < 16) return 'midday' // 午后
  if (h >= 16 && h < 19) return 'pinkdusk' // 晚霞
  if (h >= 19 && h < 21) return 'sunset' // 落日
  return 'night' // 星夜
}

// 真实时间的「小时 + 分钟」，用于太阳 / 月亮在天空弧线上的位置
export function clockHour(date: Date = new Date()): number {
  return date.getHours() + date.getMinutes() / 60
}

/** 本地日期 → 「YYYY-MM-DD」 */
export function formatDate(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 0..24 的小数时刻 → 「07:30」 */
export function formatClock(hour: number): string {
  // 先化成分钟再拆，避免 0.8 * 60 = 47.999… 这种浮点误差把 22:48 显示成 22:47
  const total = ((Math.round(hour * 60) % 1440) + 1440) % 1440
  const hh = Math.floor(total / 60)
  const mm = total % 60
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}
