// CPU 侧的云场：glsl.ts 里 cloudAt 的「覆盖度」那一半，只给星点用。
//
// 为什么要在 CPU 上再算一遍：星星是一格一个的实例（sprite 层），
// 而云的密度只存在于着色器里。以前星星的底色只取竖直渐变，
// 不包含云与天体柔光——星星落进云里 / 月亮那圈柔光里时，
// 它的颜色比背景更暗，看着就是一颗脏点。回读 GPU 会打断帧，
// 所以这几个噪声函数在这里原样重写一份。
//
// ⚠ 这份是 glsl.ts 里 CLOUDS 片段的镜像：改 cloudAt 的噪声域 / 阈值 / CLOUD_SPAN 时，
//    这里必须同步，否则星星会挡住「本来没有云」的地方。

import { clamp, smoothstep01 } from '../state/palette'
import type { RGB } from '../state/palette'

/** 云场参数：全部是着色器 uniform 的 CPU 副本 */
export interface CloudField {
  /** 云线的归一化高度（= uCloudRim） */
  rim: number
  /** 噪声域的累计漂移（= uCloudDrift，单位是屏宽） */
  drift: number
  /** 噪声域随机偏移 xy + 阈值抖动 z（= uCloudSeed） */
  seed: readonly [number, number, number]
  /** 屏幕宽高比（= uAspect） */
  aspect: number
}

/** glsl 的 CLOUD_SPAN：云场在天空占比里铺开的纵向跨度 */
const CLOUD_SPAN = 2.31
/** 与 glsl 的 ASPECT_REF 同一个参考宽高比（桌面 16:9） */
const ASPECT_REF = 1.777778

const fract = (v: number): number => v - Math.floor(v)

/** GLSL hash12 的逐行镜像（float64 与 float32 的末位差异只影响云缘上的个别星点） */
function hash12(x: number, y: number): number {
  // vec3 p3 = fract(vec3(p.xyx) * 0.1031)
  const ax = fract(x * 0.1031)
  const ay = fract(y * 0.1031)
  // p3 += dot(p3, p3.yzx + 33.33)
  const d = ax * (ay + 33.33) + ay * (ax + 33.33) + ax * (ax + 33.33)
  const bx = ax + d
  const by = ay + d
  const bz = ax + d
  return fract((bx + by) * bz)
}

/** GLSL vnoise 的镜像：smoothstep 插值的值噪声 */
function vnoise(x: number, y: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const a = hash12(ix, iy)
  const b = hash12(ix + 1, iy)
  const c = hash12(ix, iy + 1)
  const d = hash12(ix + 1, iy + 1)
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
}

/** glsl 的 cloudNoise：两层值噪声叠出云团 */
const cloudNoise = (x: number, y: number): number =>
  vnoise(x, y) * 0.7 + vnoise(x * 2.2 + 7.3, y * 2.2 + 1.7) * 0.3

/**
 * 一格天里的云：cover 是覆盖度（0..1），ink 是这层云在底色上压了多少（0..1）
 */
interface CloudSample {
  cover: number
  ink: number
}

/** 复用同一个结果对象：星点每帧要问一百来次，不要每次都新建一个 */
const sample: CloudSample = { cover: 0, ink: 0 }

/**
 * 归一化坐标（0..1、从上往下）处这一格云的覆盖度。
 * 云线以下（ny > rim）没有云；越贴近地平线越淡（glsl 的 fade），淡到 0 不留切线。
 * 返回的是内部复用对象，调用方要么立刻用掉，要么拷走。
 */
function cloudAt(field: CloudField, nx: number, ny: number): CloudSample {
  sample.cover = 0
  sample.ink = 0
  const rim = Math.max(field.rim, 1e-3)
  const nn = ny / rim
  if (nn > 1) return sample
  const fade = 1 - smoothstep01(clamp((nn - 0.563) / (1 - 0.563), 0, 1))
  if (fade <= 0) return sample

  const ph = smoothstep01(clamp(nn, 0, 1))
  // 噪声域横向跟着宽高比走：竖屏上云被抻成竖带就不好看了（同 glsl 的 cloudScaleX）
  const asx = Math.sqrt(clamp(field.aspect / ASPECT_REF, 0.18, 2.2))
  const ux = nx * 6 * asx + field.seed[0]
  const uy = nn * CLOUD_SPAN + field.seed[1]
  // 远近两层各自刚性平移：天顶满速，贴地平线 0.45 速度
  const nearX = ux - field.drift * 6 * asx
  const farX = ux - field.drift * 2.7 * asx
  const nNear = cloudNoise(nearX, uy)
  const n = nNear + (vnoise(farX, uy) - nNear) * ph
  // 极低频团簇遮罩：云成片出现，中间留出晴空
  const clump = smoothstep01(clamp((vnoise(nearX * 0.35 + 11.2, uy * 0.45 + 4.4) - 0.36) / 0.28, 0, 1))
  const lo = 0.52 - field.seed[2] * 0.07
  const cover = smoothstep01(clamp((n - lo) / 0.1, 0, 1)) * clump
  // 0.68 是 glsl 里云的最终混合系数（cloudOver 的 c.x * 0.68 * fade）
  sample.cover = cover
  sample.ink = cover * 0.68 * fade
  return sample
}

/**
 * 这一格天大概有多亮、什么颜色：竖直渐变 + 云 + 天体柔光。
 * 星点必须比它脚下的这片天更亮，所以取色要按这个近似值来混，而不是只按渐变。
 * （天体柔光 = glsl 的 celestialGlowAt，只算星点用得到的后半截。）
 *
 * 颜色写进 out（一帧要问一百来次，不新建数组）；返回值是那一格云的厚度——
 * 云厚的地方星星该被挡住，顺手带出来就不用再跑一次噪声。
 */
export function skyAt(
  out: RGB,
  field: CloudField,
  base: RGB,
  inkColor: RGB,
  celestial: { x: number; y: number; amt: number; tint: RGB },
  nx: number,
  ny: number,
): number {
  const c = cloudAt(field, nx, ny)
  const ink = c.ink
  // 云只提亮、不压暗（同 glsl 的 cloudOver）：月亮那圈柔光把天照得比云色还亮时，
  // 往云色混就是压暗，星点取色也会跟着偏暗。
  out[0] = base[0] + Math.max(inkColor[0] - base[0], 0) * ink
  out[1] = base[1] + Math.max(inkColor[1] - base[1], 0) * ink
  out[2] = base[2] + Math.max(inkColor[2] - base[2], 0) * ink
  const cover = c.cover

  if (celestial.amt > 0.001) {
    // narrowUV：以屏幕窄边为尺度，光斑在竖屏上也不会被抽长
    const span = Math.max(Math.min(field.aspect, 1), 0.2)
    const sx = (nx * field.aspect) / span
    const sy = ny / span
    let dx = sx - (celestial.x * field.aspect) / span
    const dy = sy - celestial.y / span
    dx *= 0.76
    const glow = Math.exp(-(dx * dx + dy * dy) / 0.024) * celestial.amt
    if (glow > 0.004) {
      // 0.42 是 glsl 里柔光的强度系数
      // 不夹到 255：月亮正中间那圈柔光本来就超出显示范围（半浮点 RT 里也存得下）
      const g = glow * 0.42
      out[0] += celestial.tint[0] * g
      out[1] += celestial.tint[1] * g
      out[2] += celestial.tint[2] * g
    }
  }
  return cover
}
