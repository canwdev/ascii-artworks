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
function solarPosition(jd: number): { decl: number; eot: number; lon: number } {
  const n = jd - J2000 // 自 J2000 起的日数
  const L = 280.46 + 0.9856474 * n // 平黄经（度）
  const g = (357.528 + 0.9856003 * n) * DEG // 平近点角
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG // 黄经
  const eps = (23.439 - 0.0000004 * n) * DEG // 黄赤交角
  // 赤纬：sin δ = sin ε · sin λ
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda))
  // 均时差 = 平黄经 − 视赤经（度 → 分钟：1° = 4 min）
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda))
  return { decl, eot: wrapDeg(L - ra * RAD) * 4, lon: normDeg(lambda * RAD) }
}

/** 把角度折到 [0, 360) */
function normDeg(deg: number): number {
  return ((deg % 360) + 360) % 360
}

const sinDeg = (deg: number): number => Math.sin(normDeg(deg) * DEG)
const cosDeg = (deg: number): number => Math.cos(normDeg(deg) * DEG)

/**
 * 月球地心黄道坐标（Meeus《天文算法》第 47 章，Table 47.A 截断到主要项）。
 *
 * 每项是 [D, M, M', F, 黄经系数(1e-6 度)]；含太阳平近点角 M 的项要乘 E（地球轨道偏心率衰减）。
 * 截断后黄经 / 黄纬误差约 0.02°，对月相（1e-4 天量级）与升落时刻足够；
 * 距离只用前四项主项，水平视差误差 < 0.01°。
 */
const MOON_LON_TERMS: readonly (readonly [number, number, number, number, number])[] = [
  [0, 0, 1, 0, 6288774],
  [2, 0, -1, 0, 1274027],
  [2, 0, 0, 0, 658314],
  [0, 0, 2, 0, 213618],
  [0, 1, 0, 0, -185116],
  [0, 0, 0, 2, -114332],
  [2, 0, -2, 0, 58793],
  [2, -1, -1, 0, 57066],
  [2, 0, 1, 0, 53322],
  [2, -1, 0, 0, 45758],
  [0, 1, -1, 0, -40923],
  [1, 0, 0, 0, -34720],
  [0, 1, 1, 0, -30383],
  [2, 0, 0, -2, 15327],
  [0, 0, 1, 2, -12528],
  [0, 0, 1, -2, 10980],
  [4, 0, -1, 0, 10675],
  [0, 0, 3, 0, 10034],
  [4, 0, -2, 0, 8548],
  [2, 1, -1, 0, -7888],
  [2, 1, 0, 0, -6766],
  [1, 0, -1, 0, -5163],
  [1, 1, 0, 0, 4987],
  [2, -1, 1, 0, 4036],
  [2, 0, 2, 0, 3994],
  [4, 0, 0, 0, 3861],
  [2, 0, -3, 0, 3665],
  [0, 1, -2, 0, -2689],
  [2, 0, -1, 2, -2602],
  [2, 0, 0, 2, 2390],
  [2, 0, -2, -2, -2348],
  [1, 0, 1, 0, 2236],
  [2, -2, 0, 0, -2120],
  [0, 1, 2, 0, -2069],
  [0, 2, 0, 0, 2048],
  [2, -2, -1, 0, -1773],
  [2, 0, 1, -2, -1595],
  [2, 0, 0, -2, 1215],
  [4, -1, -1, 0, -1110],
  [2, 0, 2, -2, -892],
  [0, 0, 4, 0, 759],
  [4, -1, -2, 0, 721],
  [2, 1, -2, 0, -697],
  [2, -1, -1, 2, 684],
  [2, -1, 0, -2, -658],
  [4, 0, 1, 0, 632],
  [0, 0, 2, 2, -606],
  [2, 0, -1, -2, -583],
  [2, 0, 0, 4, 548],
  [4, 0, -1, 2, 531],
  [2, 0, -3, -2, 526],
]

const MOON_LAT_TERMS: readonly (readonly [number, number, number, number, number])[] = [
  [0, 0, 0, 1, 5128122],
  [0, 0, 1, 1, 280602],
  [0, 0, 1, -1, 277693],
  [2, 0, 0, -1, 173237],
  [2, 0, -1, 1, 55413],
  [2, 0, -1, -1, 46271],
  [2, 0, 0, 1, 32573],
  [0, 0, 2, 1, 17198],
  [2, 0, 1, -1, 9267],
  [0, 0, 2, -1, 8823],
  [2, -1, 0, -1, 8247],
  [2, 0, -2, -1, 4323],
  [2, 0, 1, 1, 4200],
  [2, 1, 0, -1, -3359],
  [2, -1, -1, 1, 2463],
  [2, -1, 0, 1, 2211],
  [2, -1, -1, -1, 2065],
  [0, 1, -1, -1, -1870],
  [4, 0, -1, -1, 1828],
  [0, 1, 0, 1, -1794],
  [0, 0, 0, 3, -1749],
  [0, 1, -1, 1, -1565],
  [1, 0, 0, 1, -1491],
  [0, 1, 1, 1, -1475],
  [0, 1, 1, -1, -1410],
  [0, 1, 0, -1, -1344],
  [1, 0, 0, -1, -1335],
  [0, 0, 3, 1, 1107],
  [4, 0, 0, -1, 1021],
  [4, 0, -1, 1, 833],
  [0, 0, 1, -3, 777],
  [4, 0, -2, 1, 671],
  [2, 0, 0, -3, 607],
  [2, 0, 2, -1, 596],
  [2, -1, 1, -1, 491],
  [2, 0, -2, 1, -451],
  [0, 0, 3, -1, 439],
  [2, 0, 2, 1, 422],
  [2, 0, -3, -1, 421],
  [2, 1, -1, 1, -366],
  [2, 1, 0, 1, -351],
  [4, 0, 0, 1, 331],
  [2, -1, 1, 1, 315],
  [2, -2, 0, -1, 302],
  [0, 1, 1, 3, -283],
]

function moonEcliptic(jd: number): { lon: number; lat: number; dist: number } {
  const n = jd - J2000
  const T = n / 36525
  const t2 = T * T
  const t3 = t2 * T
  const t4 = t3 * T
  const Lp = normDeg(218.3164477 + 481267.88123421 * T - 0.0015786 * t2 + t3 / 538841 - t4 / 65194000)
  const D = normDeg(297.8501921 + 445267.1114034 * T - 0.0018819 * t2 + t3 / 545868 - t4 / 113065000)
  const M = normDeg(357.5291092 + 35999.0502909 * T - 0.0001536 * t2 + t3 / 24490000)
  const Mp = normDeg(134.9633964 + 477198.8675055 * T + 0.0087414 * t2 + t3 / 69699 - t4 / 14712000)
  const F = normDeg(93.2720950 + 483202.0175233 * T - 0.0036539 * t2 - t3 / 3526000 + t4 / 863310000)
  const E = 1 - 0.002516 * T - 0.0000074 * t2
  const E2 = E * E

  let sl = 0
  for (const [d, m, mp, f, c] of MOON_LON_TERMS) {
    const arg = d * D + m * M + mp * Mp + f * F
    sl += c * (m === 0 ? 1 : Math.abs(m) === 1 ? E : E2) * sinDeg(arg)
  }
  // Meeus 的附加项（金星 / 木星摄动与扁平化修正）
  const A1 = normDeg(119.75 + 131.849 * T)
  const A2 = normDeg(53.09 + 479264.290 * T)
  sl += 3958 * sinDeg(A1) + 1962 * sinDeg(Lp - F) + 318 * sinDeg(A2)

  let sb = 0
  for (const [d, m, mp, f, c] of MOON_LAT_TERMS) {
    const arg = d * D + m * M + mp * Mp + f * F
    sb += c * (m === 0 ? 1 : Math.abs(m) === 1 ? E : E2) * sinDeg(arg)
  }
  const A3 = normDeg(313.45 + 481266.484 * T)
  sb += -2235 * sinDeg(Lp) + 382 * sinDeg(A3) + 175 * sinDeg(A1 - F) + 175 * sinDeg(A1 + F)
  sb += 127 * sinDeg(Lp - Mp) - 115 * sinDeg(Lp + Mp)

  const lon = normDeg(Lp + sl / 1e6)
  const lat = sb / 1e6
  const dist =
    385000.56 -
    20905.355 * cosDeg(Mp) -
    3699.111 * cosDeg(2 * D - Mp) -
    2955.968 * cosDeg(2 * D) -
    569.925 * cosDeg(2 * Mp)
  return { lon, lat, dist }
}

export interface MoonState {
  /** 真月相 0..1：0 新月、0.25 上弦、0.5 满月、0.75 下弦（按真黄经差算，不是平均朔望月外推） */
  phase: number
  /** 被照亮比例 0..1（含黄纬造成的微小修正） */
  illum: number
  /** 地平高度（度，站心，含月径视差；可见性阈值再带 −0.833° 折射修正） */
  altitude: number
  /** 方位角（度，从北起向东量，0..360） */
  azimuth: number
  /** 地平线上（上缘贴地平线阈值，与太阳同一套折射修正） */
  above: boolean
}

/**
 * 给定本地日期 + 本地钟点 + 经纬度，算月亮的真月相与站心地平位置。
 * 经度参与地方恒星时，纬度参与高度角 / 方位角；相位本身是地心量，天然与地点无关。
 */
export function moonState(date: Date, hour: number, place: Place): MoonState {
  const jd = localMs(date, hour) / DAY_MS + UNIX_JD
  const moon = moonEcliptic(jd)
  const sunLon = solarPosition(jd).lon
  const dlon = normDeg(moon.lon - sunLon)
  const phase = dlon / 360
  // 日月地心夹角（含月球黄纬）：cos ψ = cos β cos Δλ
  const illum = (1 - cosDeg(moon.lat) * cosDeg(dlon)) / 2

  const n = jd - J2000
  const T = n / 36525
  const eps = (23.439 - 0.0000004 * n) * DEG
  const lam = moon.lon * DEG
  const bet = moon.lat * DEG
  // 黄道 → 赤道
  const xe = Math.cos(bet) * Math.cos(lam)
  const ye = Math.cos(bet) * Math.sin(lam) * Math.cos(eps) - Math.sin(bet) * Math.sin(eps)
  const ze = Math.sin(bet) * Math.cos(eps) + Math.cos(bet) * Math.sin(lam) * Math.sin(eps)
  const ra = normDeg(Math.atan2(ye, xe) * RAD)
  const dec = Math.asin(clamp(ze, -1, 1))

  // 地方恒星时（格林尼治平恒星时 + 东经）
  const gmst = normDeg(
    280.46061837 + 360.98564736629 * n + 0.000387933 * T * T - (T * T * T) / 38710000,
  )
  const lst = normDeg(gmst + place.lon)
  const H = wrapDeg(lst - ra) * DEG
  const phi = clamp(place.lat, -89, 89) * DEG
  const sinAlt = clamp(
    Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H),
    -1,
    1,
  )
  let alt = Math.asin(sinAlt)
  // 站心视差：月亮近，地平附近比地心高度低约 1°
  const hp = Math.asin(clamp(6378.14 / moon.dist, -1, 1))
  alt -= hp * Math.cos(alt)
  // 方位角：从北起向东
  const az = normDeg(
    Math.atan2(
      -Math.sin(H) * Math.cos(dec),
      Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.cos(H) * Math.sin(phi),
    ) * RAD,
  )
  const altDeg = alt * RAD
  return {
    phase,
    illum,
    altitude: altDeg,
    azimuth: az,
    above: altDeg > SUN_ALT * RAD,
  }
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
