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
 * 「自动」精度档算出来的 DPR：跟随屏幕，封顶 2，再受像素预算约束。
 * HUD 上「自动（x）」的标签也用这个算，保证显示和实际一致。
 */
export function autoDpr(cssW: number, cssH: number, native: number): number {
  const base = Math.min(native || 1, 2)
  const area = Math.max(1, cssW * cssH)
  if (area * base * base <= PIXEL_BUDGET) return base
  return Math.max(0.5, Math.sqrt(PIXEL_BUDGET / area))
}
