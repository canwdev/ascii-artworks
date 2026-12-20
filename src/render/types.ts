// 渲染层共享类型：格子布局、uniform 表、以及传给 CPU 侧实体 / 着色器层的上下文。

import type * as THREE from 'three'
import type { Palette, RGB, Season, SeasonKey } from '../state/palette'
import type { CelestialMode } from '../state/config'
import type { SunTimes, MoonState } from '../state/solar'
import type { CloudField } from './clouds'

/** 格子布局：cell RT 的尺寸，row 0 在天空顶部 */
export interface Grid {
  cols: number
  rows: number
  horizonRow: number
}

/** three 的 uniform 表（保持宽松，方便各趟着色器共享同一份 U） */
export type UniformMap = Record<string, THREE.IUniform>

/** 字符 → 图集序号，供实体自己拼实例数据 */
export type GlyphIndex = Record<string, number>

/** 烟囱的烟柱：CPU 侧只给几何与颜色，实际绘制在合成层按像素软渲染（不走字符） */
export interface SmokePlume {
  x: number // 烟囱口 x（归一化，从左）
  y: number // 烟囱口 y（归一化，从上）
  len: number // 柱高（占屏高的比例）
  drift: number // 柱顶的水平偏移（占屏宽的比例，跟着风）
  width: number // 烟囱口处的半宽（占屏宽的比例）
  density: number // 0 = 不画
  bend: number // 弯折指数：大 = 先直后歪（无风），小 = 一路斜出去（大风）
  turb: number // 0..1 湍流强度：风越大，烟团越碎、翻得越快
  color: RGB
}

/** 一帧里各收集函数能看到的全部状态 */
export interface RenderCtx {
  grid: Grid
  palette: Palette
  season: Season
  /** 真实季名：木屋据此决定屋顶积雪 / 墙脚雪堆（调色板里只有混合后的色，分不出冬） */
  seasonKey: SeasonKey
  stops: RGB[]
  /** 八个色标的纵向位置（随地平线缩放，CPU 侧取底色用） */
  stopY: number[]
  atlasIndex: GlyphIndex
  time: number
  windSpeed: number
  /** 烟柱噪声相位（engine 按 dt 积分，着色器与字形层共用同一份） */
  smokePhase: number
  celestial: CelestialMode
  hour: number
  /** 当天的日出 / 日落（真实钟点）：天体弧线按它算，于是夏天弧线长、冬天弧线短 */
  sun: SunTimes
  /** 当前时刻月亮的真月相与站心地平位置（由 engine 每帧按日期 / 时刻 / 经纬度算） */
  moon: MoonState
  turbineX: number
  houseX: number
  cellW: number
  cellH: number
  w: number
  h: number
  strokeBase: number
  /** 云场参数（uCloudRim / uCloudDrift / uCloudSeed / uAspect 的 CPU 副本）：星点要在 CPU 侧估云 */
  cloud: CloudField
  /** 天体柔光的当前强度（= uCelestial.z）：星点据此避开月亮周围那圈亮斑 */
  celestialAmt: number
  /** 烟柱：由 collectHouse 写入，由合成层按像素画（相位 / 时间另取） */
  smoke: SmokePlume
  /** 烟囱的可点区域（归一化，左上角 + 宽高）：点它切换冒不冒烟 */
  chimney: HitBox
  /** 风车的可点区域（轮毂周围一圈）：点它切换转不转 */
  turbine: HitBox
  /** 房子的可点区域（窗 + 门那片墙）：点它切换灯 */
  house: HitBox
  /** 这一帧要不要冒烟（设置里的 showSmoke） */
  showSmoke: boolean
  /** 这一帧木屋的灯开不开（设置里的 houseLights） */
  houseLights: boolean
  /** 木屋的灯源：合成层据此从窗户 / 门里往外出光 */
  glow: GlowField
}

/** 一盏灯：中心（归一化）+ 半径（设备像素） */
export interface GlowSource {
  x: number
  y: number
  r: number
}

/** 同时最多几盏（窗 3 + 门 + 门灯，留一点余量） */
export const MAX_GLOW_SOURCES = 6

/** 木屋的整组灯：灯源由 collectHouse 每帧填，超出 MAX 的会被丢弃 */
export interface GlowField {
  sources: GlowSource[]
  count: number
  amount: number // 0 = 灯关着 / 白天
  color: RGB
}

/** 点击热区（归一化坐标，原点在左上） */
export interface HitBox {
  x: number
  y: number
  w: number
  h: number
}

/** 实体自身演化的输入 */
export interface EntityUpdateCtx {
  time: number
  windSpeed: number
  palette: Palette
  season: Season
  /** 风车转不转（点风车切的那个开关）；停转时叶片角度就冻在当下位置 */
  turbineSpin: boolean
}
