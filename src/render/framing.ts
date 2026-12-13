// 构图取景线：黄金分割。
// 天空 / 田地的分界、风机的轮毂高度都按它摆，画面不用凭手感试。

export const PHI = (1 + Math.sqrt(5)) / 2 // 1.618
export const GOLDEN = 1 / PHI // 0.618 —— 大分（风机的叶片长度依然向它取整）
export const GOLDEN_MINOR = 1 - GOLDEN // 0.382 —— 小分（地平线的纵向位置，从上往下量）
export const GOLDEN_TINY = GOLDEN * GOLDEN_MINOR // 0.236 —— 风机的轮毂高度（从上往下量）

// 两件实体别挤在中线上：木屋退到左侧、风机退到右侧，中间留出大片麦田。
export const HOUSE_X = 0.17 // 木屋横向位置（0..1，木屋中心）
export const TURBINE_X = 0.8 // 风机横向位置（0..1，塔身 / 轮毂）
