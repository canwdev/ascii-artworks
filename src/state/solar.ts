// 日出 / 日落：只靠日期、经纬度和时区算（NOAA 简化式），不联网、不要权限。
//
// 刻意不用 navigator.geolocation：`file://` 下 Chrome 把它当非安全上下文直接拒绝，
// WE 里也不保证给权限，跟「单文件、离线可开」的硬约束冲突。位置改成设置里的一对滑杆。
//
// 两个容易漏的修正都加上了，否则算出来的时刻会偏十几分钟：
//   · 均时差：真太阳时与平太阳时差 ±16 分钟（冬至前后约 +5 分钟）；
//   · 大气折射 + 太阳半径：日出日落按太阳「上缘贴地平线」（高度角 −0.833°）算，
//     昼长因此比「日心在地平线」多出 6~10 分钟。
//
// 算出来的都是「本地钟点」，引擎把它当成真实时间轴：
// 光位关键帧由它锚定（日出 / 日落就落在真实钟点上，见 palette.ts 的 lightFrames），
// 太阳 / 月亮的弧线也直接用它，于是光影、星空、受光全都跟着季节与位置走。

export interface Place {
  /** 纬度：正 = 北纬 */
  lat: number
  /** 经度：正 = 东经 */
  lon: number
}

/** 默认位置取广东（深圳一带，东经 114.06、北纬 22.54）：面板里纬度 / 经度两根滑杆随时可改 */
export const DEFAULT_PLACE: Place = { lat: 22.54, lon: 114.06 }

const DEG = Math.PI / 180
/** 日出日落的高度角：大气折射（−0.567°）+ 太阳视半径（−0.266°），即「上缘」贴地平线 */
const SUN_ALT = -0.833 * DEG

export interface SunTimes {
  /** 日出（本地钟点，0..24 小数） */
  sunrise: number
  /** 日落（本地钟点，0..24 小数） */
  sunset: number
}

const clamp = (v: number, min: number, max: number): number => (v < min ? min : v > max ? max : v)

/** 一年里的第几天（1 = 1 月 1 日）。用 UTC 差值算，避开夏令时那天不是 24 小时 */
function dayOfYear(date: Date): number {
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  const jan1 = Date.UTC(date.getFullYear(), 0, 1)
  return Math.round((day - jan1) / 86_400_000) + 1
}

/** 把角度折到 ±180° */
function wrapDeg(deg: number): number {
  return ((((deg + 180) % 360) + 360) % 360) - 180
}

/**
 * 当天的日出 / 日落。
 * 广东冬至约 06:56 / 17:43、夏至约 05:39 / 19:12，跟气象台的表差一两分钟。
 */
export function sunTimes(date: Date = new Date(), place: Place = DEFAULT_PLACE): SunTimes {
  const n = dayOfYear(date)
  // 太阳赤纬（±23.44°）：余弦式在二至点附近比线性近似稳
  const decl = -23.44 * Math.cos((2 * Math.PI * (n + 10)) / 365) * DEG
  // 纬度夹到 ±66°：再往上 tan 会炸，极圈里本来就只有极昼 / 极夜
  const phi = clamp(place.lat, -66, 66) * DEG

  // 均时差（分钟）：真太阳时领先平太阳时的量
  const b = (2 * Math.PI * (n - 81)) / 364
  const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b)

  // 正午：先按时区中央经线摆平（东经 120° 是 UTC+8 的中央经线），再减掉均时差。
  // 经度与时区对不上时（中国西半部尤甚）这里的差就是几十分钟到两小时。
  const meridian = -date.getTimezoneOffset() / 4 // 分钟 → 度（15° / 60min = 1/4）
  // ±4 小时已经超过现实里任何时区错配：夹住它，免得关键帧被顶出 24 小时之外
  const shift = clamp(wrapDeg(place.lon - meridian) / 15, -4, 4)
  const noon = 12 - shift - eot / 60

  // 时角：cosH₀ = (sin h₀ − sinφ·sinδ) / (cosφ·cosδ)
  const cosH = (Math.sin(SUN_ALT) - Math.sin(phi) * Math.sin(decl)) / (Math.cos(phi) * Math.cos(decl))
  // 半昼长再夹一次：极昼附近也不能把日出顶到前一天 / 日落顶到次日
  const half = Math.min(Math.acos(clamp(cosH, -1, 1)) / DEG / 15, Math.min(noon, 24 - noon))
  return { sunrise: noon - half, sunset: noon + half }
}

/**
 * 名义时刻 → 当天真实钟点：6 = 日出、12 = 正午、18 = 日落（白天另有不对称的锚点也无妨，
 * 超出 6..18 的部分按夜长比例铺开）。
 *
 * 光位关键帧用它把「日出后 1 小时」「日落前 0.8 小时」这类锚点落到今天的钟表上：
 * 于是冬天 16:49 就是落日，夏天 19:11 才是。调色板、天体弧线、星空浓度都跟着它走。
 */
export function sunClock(nominal: number, times: SunTimes): number {
  const { sunrise, sunset } = times
  const dayLen = sunset - sunrise
  // 极昼 / 极夜（或纬度被夹到极点）时没什么可换算的，直接把名义时刻当钟点
  if (!(dayLen > 0.01 && dayLen < 23.99)) return ((nominal % 24) + 24) % 24
  if (nominal >= 6 && nominal <= 18) return sunrise + ((nominal - 6) / 12) * dayLen
  return (sunset + ((nominal - 18) / 12) * (24 - dayLen)) % 24
}
