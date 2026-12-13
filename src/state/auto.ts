// 「自动」模式：按当前日期与时刻挑季节 / 光影。
// 由 App 里的 useNow(15s) 驱动：季节每月一换，光影按当天的真实时间连续渐变（见 lightAt(hour, frames)）。

import { frameSegment } from './palette'
import type { LightFrame, LightKey, SeasonKey } from './palette'

export function autoSeasonKey(date: Date = new Date()): SeasonKey {
  const m = date.getMonth() + 1
  if (m >= 3 && m <= 5) return 'spring'
  if (m >= 6 && m <= 8) return 'summer'
  if (m >= 9 && m <= 11) return 'autumn'
  return 'winter'
}

// 只用来给面板上的「自动 · xx」挑一个名字：跟调色板取标签的规则一模一样
// （落在哪一段、段内过半就换下一挡）。frames 是当天的真实关键帧：
// 冬至日出 07:11、落日 16:49，所以 17:00 会显示晚霞 / 落日而不是清晨。
export function autoLightKey(hour: number, frames: LightFrame[]): LightKey {
  const { a, b, t } = frameSegment(hour, frames)
  return t < 0.5 ? a.key : b.key
}

// 真实时间的「小时 + 分钟」（例如 16.83 = 16:50）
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
