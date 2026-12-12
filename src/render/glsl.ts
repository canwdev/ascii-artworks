// 共享 GLSL 片段：噪声、风场、竖直渐变。
// three 会把这些 ShaderMaterial 编译成 GLSL ES 3.00（自动注入 #version 300 es），
// 所以这里用 texture() 与 gl_FragColor（被定义为 pc_fragColor）都是安全的。

export const QUAD_VS = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

export const HASH = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// 与原版 hash2 同构，用于每格随机
float hash2(vec2 p) {
  return fract(sin(p.x * 127.1 + p.y * 311.7) * 43758.5453123);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}`

export const WIND = /* glsl */ `
uniform float uTime;
uniform float uWindSpeed;
uniform float uWaveAmp;
uniform float uWindMul;
uniform float uAmpMul;
uniform float uStiff;
uniform float uSparsity;
uniform vec4 uPointer;      // xy: 归一化位置, z: 横向速度, w: 是否激活
uniform vec4 uRipples[8];   // xy: 中心, z: 半径, w: life * strength * 1.45
uniform int uRippleCount;

// 原版 sampleWindField 的 GPU 版：梯度噪声 + 双正弦 + 指针推挤 + 点击涟漪
float windWave(vec2 nv, float t) {
  float ws = uWindSpeed * uWindMul;
  float amp = uWaveAmp * uAmpMul;
  float n = (vnoise(vec2(nv.x * 5.2 - t * 0.55 * ws, nv.y * 3.8 + t * 0.18)) - 0.5) * 0.9;
  float w1 = sin(nv.x * 10.5 - t * 2.1 * ws * uStiff + nv.y * 3.0);
  float w2 = sin(nv.x * 19.5 - t * 3.2 * ws * uStiff - nv.y * 4.5) * 0.5;
  float wave = (n * 1.15 + w1 * 0.55 + w2 * 0.35) * amp;

  if (uPointer.w > 0.5) {
    vec2 d = nv - uPointer.xy;
    d.y *= 0.72;
    float dist = length(d);
    if (dist < 0.18 && dist > 0.0001) {
      float falloff = 1.0 - dist / 0.18;
      float radialPush = (d.x / dist) * 1.35 + uPointer.z * 16.0;
      wave += falloff * falloff * clamp(radialPush, -1.7, 1.7);
    }
  }

  for (int i = 0; i < 8; i++) {
    if (i >= uRippleCount) break;
    vec4 rp = uRipples[i];
    vec2 d = nv - rp.xy;
    d.y *= 0.72;
    float dist = length(d);
    float band = abs(dist - rp.z);
    if (band < 0.09) {
      float ring = cos((band / 0.09) * 1.5707963);
      wave += ring * rp.w;
    }
  }
  return wave;
}`

export const SKYGRAD = /* glsl */ `
uniform vec3 uStops[8];
// 八个色标（0, .13, .25, .33, .39, .47, .64, 1）竖直插值，等价于原版的线性渐变
vec3 skyGrad(float ny) {
  float y = clamp(ny, 0.0, 1.0);
  if (y < 0.13) return mix(uStops[0], uStops[1], y / 0.13);
  if (y < 0.25) return mix(uStops[1], uStops[2], (y - 0.13) / 0.12);
  if (y < 0.33) return mix(uStops[2], uStops[3], (y - 0.25) / 0.08);
  if (y < 0.39) return mix(uStops[3], uStops[4], (y - 0.33) / 0.06);
  if (y < 0.47) return mix(uStops[4], uStops[5], (y - 0.39) / 0.08);
  if (y < 0.64) return mix(uStops[5], uStops[6], (y - 0.47) / 0.17);
  return mix(uStops[6], uStops[7], clamp((y - 0.64) / 0.36, 0.0, 1.0));
}`
