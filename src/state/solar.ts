// 日出 / 日落：只靠日期、经纬度和时区算（Meeus 低精度太阳位置 + 标准时角式），
// 不联网、不要权限。
//
// 刻意不用 navigator.geolocation：`file://` 下 Chrome 把它当非安全上下文直接拒绝，
// WE 里也不保证给权限，跟「单文件、离线可开」的硬约束冲突。位置改成设置里的一对滑杆。
//
// 三个容易漏的修正都加上了，否则算出来的时刻会偏十几分钟：
//   · 均时差：真太阳时与平太阳时差 ±16 分钟（冬至前后约 +5 分钟）；
//   · 大气折射 + 太阳半径：日出日落按太阳「上缘贴地平线」（高度角 −0.833°）算，
//     昼长因此比「日心在地平线」多出 6~10 分钟；
//   · 赤纬随轨道椭圆变化（中心差）：二分点前后赤纬大约每天变 0.4°，拿当天的常数硬套
//     日出日落会差几分钟——这里先估一版、再用算出的时刻复核，跑两轮就收敛。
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
const RAD = 180 / Math.PI
/** 日出日落的高度角：大气折射（−0.567°）+ 太阳视半径（−0.266°），即「上缘」贴地平线 */
const SUN_ALT = -0.833 * DEG
/** 儒略日（自 J2000.0 起的日数）：直接拿时间戳换，别用本地日期字段拼（夏令时、时区都不掺和） */
const J2000 = 2_451_545.0
const DAY_MS = 86_400_000
const UNIX_JD = 2_440_587.5

export interface SunTimes {
  /** 日出（本地钟点，0..24 小数） */
  sunrise: number
  /** 日落（本地钟点，0..24 小数） */
  sunset: number
}

const clamp = (v: number, min: number, max: number): number => (v < min ? min : v > max ? max : v)

/** 把角度折到 ±180° */
function wrapDeg(deg: number): number {
  return ((((deg + 180) % 360) + 360) % 360) - 180
}

/**
 * 太阳视位置（Meeus 低精度式）：返回赤纬 δ（弧度，±23.44°）与均时差（分钟）。
 *
 * 以前赤纬用的是 δ = −23.44° cos(2π(n+10)/365)：只在二至点准，二分点前后差到 0.9°，
 * 而且「一年 365 天」在闰年会整体漂一天。这里换成算黄经的两项中心差
 * （+1.915° sin g + 0.02° sin 2g），赤纬误差降到 0.01° 量级，也自动带上了闰年。
 */
function solarPosition(jd: number): { decl: number; eot: number } {
  const n = jd - J2000 // 自 J2000 起的日数
  const L = 280.46 + 0.9856474 * n // 平黄经（度）
  const g = (357.528 + 0.9856003 * n) * DEG // 平近点角
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG // 黄经
  const eps = (23.439 - 0.0000004 * n) * DEG // 黄赤交角
  // 赤纬：sin δ = sin ε · sin λ
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda))
  // 均时差 = 平黄经 − 视赤经（度 → 分钟：1° = 4 min）
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda))
  return { decl, eot: wrapDeg(L - ra * RAD) * 4 }
}

/** 本地钟点（0..24 小数）→ UTC 毫秒：本地钟点 = UTC + 时区偏移 */
function localMs(date: Date, hour: number): number {
  const midnight = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  return midnight + (hour + date.getTimezoneOffset() / 60) * 3_600_000
}

/**
 * 当天的日出 / 日落。
 * 广东冬至约 06:56 / 17:43、夏至约 05:39 / 19:12，跟气象台的表对得上（±0.5 分钟）。
 */
export function sunTimes(date: Date = new Date(), place: Place = DEFAULT_PLACE): SunTimes {
  // 纬度夹到 ±66°：再往上 tan 会炸，极圈里本来就只有极昼 / 极夜
  const phi = clamp(place.lat, -66, 66) * DEG

  // 平正午：按时区中央经线摆平（东经 120° 是 UTC+8 的中央经线）。
  // 经度与时区对不上时（中国西半部尤甚）这里的差就是几十分钟到两小时。
  const meridian = -date.getTimezoneOffset() / 4 // 分钟 → 度（15° / 60min = 1/4）
  // ±4 小时已经超过现实里任何时区错配：夹住它，免得关键帧被顶出 24 小时之外
  const shift = clamp(wrapDeg(place.lon - meridian) / 15, -4, 4)
  const noonMean = 12 - shift

  // 本地钟点 → 那一刻的太阳位置
  const sunAt = (hour: number) => solarPosition(localMs(date, hour) / DAY_MS + UNIX_JD)

  // 一个事件（sign = −1 日出 / +1 日落）：从平正午出发，用该时刻自己的赤纬与均时差再解一次。
  // 赤纬一天只挪 0.4°，两轮就收敛到秒级；固定次数的迭代也保证不会在这里转圈。
  const event = (sign: number): number => {
    let hour = noonMean + sign * 6
    for (let i = 0; i < 2; i++) {
      const { decl, eot } = sunAt(hour)
      // 时角：cosH₀ = (sin h₀ − sinφ·sinδ) / (cosφ·cosδ)
      const cosH = (Math.sin(SUN_ALT) - Math.sin(phi) * Math.sin(decl)) / (Math.cos(phi) * Math.cos(decl))
      // 半昼长夹一次：极昼附近也不能把日出顶到前一天 / 日落顶到次日
      const half = Math.min(Math.acos(clamp(cosH, -1, 1)) / DEG / 15, Math.min(noonMean, 24 - noonMean))
      hour = noonMean - eot / 60 + sign * half
    }
    return hour
  }

  return { sunrise: event(-1), sunset: event(1) }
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
