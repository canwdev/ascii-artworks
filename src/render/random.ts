// 种子化随机：一屏长什么样由 seed 决定，而不是每次调用 Math.random()。
//
// 三个好处：
//   · resize / 切季节 / 切光影不会让星星、鸟、天气重新洗牌（原来是每次 resize 都重排）；
//   · 同一条流用同样的顺序取数，小屏变大屏只是「末尾多出几颗星」，前面不动；
//   · ?seed=42 可以复现同一屏，截图和复现 bug 都靠它。
//
// 约定：随机只在 setSeed / init / 事件触发时取，**不要放进每帧渲染路径**，否则画面会闪。

export type Rng = () => number

export const TAU = Math.PI * 2

/** mulberry32：32 位状态，够快也够均匀，不引第三方依赖 */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const NAME_HASH = new Map<string, number>()

function hashName(name: string): number {
  const cached = NAME_HASH.get(name)
  if (cached !== undefined) return cached
  // FNV-1a，稳定且与运行环境无关
  let h = 0x811c9dc5
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  const v = h >>> 0
  NAME_HASH.set(name, v)
  return v
}

/** 同一种子 + 同一个名字 = 同一条流：星星、云、山、鸟各洗各的，互不串味 */
export function stream(seed: number, name: string): Rng {
  return mulberry32((seed ^ hashName(name)) >>> 0)
}

export function range(rng: Rng, min: number, max: number): number {
  return min + (max - min) * rng()
}

/** 闭区间取整 */
export function int(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1))
}

export function chance(rng: Rng, p: number): boolean {
  return rng() < p
}

export function pick<T>(rng: Rng, list: readonly T[]): T {
  return list[Math.min(list.length - 1, Math.floor(rng() * list.length))]
}

/** 新种子：只在「换一屏」时调用，允许 Math.random（不在渲染路径上） */
export function randomSeed(): number {
  return (Math.random() * 0x100000000) >>> 0
}

/** ?seed=42 固定这一屏；没有这个参数就每次打开换一个 */
export function seedFromUrl(): number | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('seed')
    if (!raw) return null
    const n = Number(raw)
    if (!Number.isFinite(n)) return null
    return Math.abs(Math.trunc(n)) >>> 0
  } catch {
    return null
  }
}

export function resolveSeed(): number {
  return seedFromUrl() ?? randomSeed()
}
