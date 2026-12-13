// 渲染层共享类型：格子布局、uniform 表、以及传给 CPU 侧实体 / 着色器层的上下文。

import type * as THREE from 'three'
import type { Palette, RGB, Season, SeasonKey } from '../state/palette'
import type { CelestialMode } from '../state/config'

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
  celestial: CelestialMode
  hour: number
  turbineX: number
  houseX: number
  cellW: number
  cellH: number
  w: number
  h: number
  strokeBase: number
}

/** 实体自身演化的输入 */
export interface EntityUpdateCtx {
  time: number
  windSpeed: number
  palette: Palette
  season: Season
}
