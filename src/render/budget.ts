// 渲染像素预算。
//
// 合成层每帧要对「每个设备像素」跑一遍片元着色器，所以能耗基本正比于
//   帧率 × 绘制缓冲像素数。
// 帧率由 settings.fpsCap 管，这里只管后者：4K / 5K / 超宽 / 200% 缩放的屏上，
// 按屏幕 DPR 直接开缓冲会到 2000 万~3000 万像素，比 1080p 贵十倍，
// 而 ASCII 的硬边风格并不需要那么多像素（降采样时画布用 imageRendering: pixelated）。

/** 绘制缓冲的设备像素上限：约等于 2560×1440。超出的部分按面积比反算 DPR */
export const PIXEL_BUDGET = 3_700_000

/**
 * 「自动」精度档算出来的 DPR：跟随屏幕，封顶 2，再受像素预算约束，
 * 最后落到 0.02 的整数倍上（小数点后两位、末位是偶数）。
 *
 * 为什么取偶数位：预算算出来的是 1.8053635538758235 这种长小数，直接当 DPR 用，
 * 面板标签只能写成「自动（1.80…」或者干脆显示一串数字；吸附到 1.80 / 1.82 之后
 * 画布尺寸也落在整像素附近，不会被取整抹掉半个像素。
 *
 * HUD 上「自动（x）」的标签用同一份计算，显示与实际一致。
 */
export function autoDpr(cssW: number, cssH: number, native: number): number {
  const base = Math.min(native || 1, 2)
  const area = Math.max(1, cssW * cssH)
  const raw = area * base * base <= PIXEL_BUDGET ? base : Math.sqrt(PIXEL_BUDGET / area)
  return snapDpr(raw)
}

/**
 * 吸附到 0.02 的整数倍（末位偶数），向下取整：
 * 像素预算那条线不能越过，宁可少半个百分点。
 * 加 1e-9 是为了 1.8 / 0.02 = 89.999… 这类浮点误差不会掉到 1.78。
 */
export function snapDpr(dpr: number): number {
  const snapped = Math.floor(dpr / 0.02 + 1e-9) * 0.02
  return Math.max(0.5, Math.round(snapped * 100) / 100)
}
