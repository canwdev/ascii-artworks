// 共享 GLSL 片段：噪声、风场、竖直渐变。
// three 会把这些 ShaderMaterial 编译成 GLSL ES 3.00（自动注入 #version 300 es），
// 所以这里用 texture() 与 gl_FragColor（被定义为 pc_fragColor）都是安全的。

export const QUAD_VS = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

// 归一化坐标 (0..1 铺满整屏) 里画出来的圆，在竖屏上会被拉成一根竖条：
// nx / ny 各自铺满一边，屏幕越窄高，同一个「半径」在横向上占的像素就越少。
// 所以「本该是个圆」的东西（天体柔光、云团、涟漪环、指针推挤）都得先换算一遍：
//   aspectUV —— 与桌面 16:9 等价的坐标：形状和桌面一模一样，涟漪用这个；
//   narrowUV —— 以屏幕窄边为尺度：天体柔光用这个，竖屏上它才不会横着吃掉大半屏；
//   cloudScaleX —— 云的噪声域缩放：取上面两者的几何平均（见下面的注释）。
export const ASPECT = /* glsl */ `
uniform float uAspect;   // uRes.x / uRes.y（物理宽高比）
#define ASPECT_REF 1.777778

// 横向缩放：1 = 桌面 16:9；竖屏手机（440×956）约 0.26
float aspectScaleX() {
  return clamp(uAspect / ASPECT_REF, 0.18, 2.2);
}
vec2 aspectUV(vec2 nv) {
  return vec2(nv.x * aspectScaleX(), nv.y);
}

// 窄边尺度坐标：宽高同尺度，1 = 屏幕窄边。桌面 16:9 退化成 (dx*1.78, dy)，
// 竖屏退化成 (dx, dy/0.46)——半径按「屏宽的几分之一」走，光斑不会被屏高抽长。
float narrowSpan() {
  return max(min(uAspect, 1.0), 0.2);
}
vec2 narrowUV(vec2 nv) {
  float s = narrowSpan();
  return vec2(nv.x * uAspect / s, nv.y / s);
}

// 云要另折一下：按 aspectUV 完全等比例缩，竖屏上横向只剩一个半云型，
// 整片天要么全白要么全空；完全不缩又会被压成细长竖条。取几何平均：
// 竖屏上云团大致是圆的，尺寸也不至于胀满屏幕。
float cloudScaleX() {
  return sqrt(aspectScaleX());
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

/** 同时存在的涟漪上限：GPU 侧 uniform 数组长度、CPU 侧淘汰上限都用它，改一处即可 */
export const MAX_RIPPLES = 12

export const WIND = /* glsl */ `
uniform float uTime;
uniform float uWindSpeed;
// 风场相位：CPU 侧逐帧按 dt 积分（∫ wind*windMul dt 与 ∫ wind*windMul*stiff dt）。
// 不能写成 uTime * uWindSpeed：自动风一改风速，已经过去的时间会把整片麦田的
// 相位整体平移 uTime * Δwind，田里就会「瞬移」/ 越跑越快，也和风车方向对不上。
uniform float uWindDisp;
uniform float uWindStiffDisp;
uniform float uWaveAmp;
uniform float uWindMul;
uniform float uAmpMul;
uniform float uStiff;
uniform float uSparsity;
uniform vec4 uPointer;      // xy: 归一化位置, z: 横向速度, w: 是否激活
uniform vec4 uRipples[${MAX_RIPPLES}];     // xy: 中心, z: 半径, w: 亮度（已含点亮曲线）
uniform vec4 uRippleShape[${MAX_RIPPLES}]; // x: 带宽, y: 纵向压缩, z: 角向频率, w: 角向相位
uniform float uRippleAngle; // 角向扰动强度（每屏的「涟漪性格」之一）
uniform int uRippleCount;

// 点击 / 自动涟漪的环：0..1，供形变与提亮共用（提亮不能只靠 wave，否则暗季的底色上只管字形不管明度）
// 环不是完美的同心圆：纵向按 ecc 压、沿角度再被揉一道，否则一眼就是圆规画的。
float rippleRing(vec2 nv) {
  float ringSum = 0.0;
  vec2 a = aspectUV(nv);
  for (int i = 0; i < ${MAX_RIPPLES}; i++) {
    if (i >= uRippleCount) break;
    vec4 rp = uRipples[i];
    vec4 sh = uRippleShape[i];
    vec2 d = a - aspectUV(rp.xy);
    d.y *= sh.y;
    float dist = length(d);
    float ang = atan(d.y, d.x);
    float w = sh.x * (1.0 + uRippleAngle * sin(ang * sh.z + sh.w));
    float band = abs(dist - rp.z);
    if (band < w) {
      ringSum += cos((band / w) * 1.5707963) * rp.w;
    }
  }
  return ringSum;
}

// 阵风：一波风扫过整片田，扫过的地方摆幅更大、扫过去之后再回弹。
// 行波 × 慢速漂移团块的乘积——纯行波会让整片田同时摆动（均匀抖动），
// 纯噪声又没有「扫过去」的方向感；两者相乘才有那种一道风压过田面的节奏。
// 返回 0..1：windWaveG 拿它放大摆幅，片元拿它点亮迎光闪。
float windGust(vec2 nv, float t) {
  float ws = uWindSpeed * uWindMul;
  float calm = smoothstep(0.0, 0.06, abs(ws));
  if (calm <= 0.0) return 0.0;
  // 团块只当包络用，漂移速度与风向无关：风速一变不会像云那样整片瞬移
  float blob = vnoise(vec2(nv.x * 3.1 + t * 0.11, nv.y * 2.4 + 4.7));
  // 前锋沿风向扫过：相位来自积分的 uWindStiffDisp，符号决定往哪边扫
  float front = 0.5 + 0.5 * sin(nv.x * 6.2 - uWindStiffDisp * 3.4 + nv.y * 2.2);
  return smoothstep(0.45, 0.95, front * mix(0.55, 0.98, blob)) * calm;
}

// 原版 sampleWindField 的 GPU 版：梯度噪声 + 双正弦 + 指针推挤 + 点击涟漪
// ring 由调用方算好传进来：涟漪环一次求值就够，不必在 windWave(VS) 里再算一遍
// gust 同理：顶点里算一次就够了，但地平线抖动与株体变形各要一次时得用同一个值
float windWaveG(vec2 nv, float t, float ring, float gust) {
  float ws = uWindSpeed * uWindMul;
  float amp = uWaveAmp * uAmpMul * (1.0 + 0.55 * gust);
  // 无风：草回到直立静止（指针推挤和涟漪仍然有效）
  // ws 的符号就是风向：正数向右吹，负数向左吹（时间项取负 ⇒ 波形反向行进）
  float calm = smoothstep(0.0, 0.06, abs(ws));
  float n = (vnoise(vec2(nv.x * 5.2 - uWindDisp * 0.55, nv.y * 3.8 + t * 0.18)) - 0.5) * 0.9;
  float w1 = sin(nv.x * 10.5 - uWindStiffDisp * 2.1 + nv.y * 3.0);
  float w2 = sin(nv.x * 19.5 - uWindStiffDisp * 3.2 - nv.y * 4.5) * 0.5;
  float wave = (n * 1.15 + w1 * 0.55 + w2 * 0.35) * amp * calm;

  if (uPointer.w > 0.5) {
    vec2 d = aspectUV(nv) - aspectUV(uPointer.xy);
    d.y *= 0.72;
    float dist = length(d);
    if (dist < 0.18 && dist > 0.0001) {
      float falloff = 1.0 - dist / 0.18;
      float radialPush = (d.x / dist) * 1.35 + uPointer.z * 16.0;
      wave += falloff * falloff * clamp(radialPush, -1.7, 1.7);
    }
  }

  wave += ring;
  return wave;
}

float windWave(vec2 nv, float t, float ring) {
  return windWaveG(nv, t, ring, windGust(nv, t));
}`

export const SKYGRAD = /* glsl */ `
uniform vec3 uStops[8];
uniform float uStopY[8];    // 八个色标的纵向位置（随地平线缩放，见 palette.stopPositions）
uniform vec3 uHorizonGlow;
uniform float uGlowStrength;
uniform float uGlowY;
uniform vec3 uCelestial;     // xy: 天体归一化位置, z: 柔光强度
uniform vec3 uCelestialTint;  // 天体光色（暖阳 / 冷月）
// 八个色标竖直插值：前六段是天空，后三段是麦田。分界位置由地平线决定，
// 所以地平线抬高时，天色的分层与那条窄过渡会一起往上走，而不是背景留在原地。
vec3 skyBase(float ny) {
  float y = clamp(ny, 0.0, 1.0);
  for (int i = 0; i < 7; i++) {
    if (y < uStopY[i + 1]) {
      float span = max(uStopY[i + 1] - uStopY[i], 1e-5);
      return mix(uStops[i], uStops[i + 1], clamp((y - uStopY[i]) / span, 0.0, 1.0));
    }
  }
  return uStops[7];
}
// 地平线辉光：一条加性的柔光带，模仿参考图里太阳/月亮压在地平线上的雾光
// （只作用在地平线以上的天空，免得把近处的麦田冲成白雾）
//
// 横向按天体的真实位置收口：辉光最亮的地方在太阳 / 月亮正下方，
// 而不是横贯整屏的一条中线亮带（那样无论天体在哪，地平线看起来都一样亮）。
vec3 skyGrad(vec2 nv) {
  float ny = nv.y;
  vec3 base = skyBase(ny);
  float d = (ny - uGlowY) / 0.085;
  float mask = 1.0 - smoothstep(uGlowY - 0.02, uGlowY + 0.05, ny);
  float horiz = 1.0;
  if (uCelestial.z > 0.001) {
    float hx = (nv.x - uCelestial.x) * (uAspect / ASPECT_REF);
    horiz = mix(0.35, 1.0, exp(-hx * hx / 0.1));
  }
  base += uHorizonGlow * uGlowStrength * exp(-d * d) * mask * horiz;
  return base;
}
// 天体周围的一圈柔光：亮的是天体那一侧的田和天（强度为 0 时完全跳过）
vec3 celestialGlowAt(vec3 col, vec2 nv) {
  if (uCelestial.z <= 0.001) return col;
  vec2 d = narrowUV(nv) - narrowUV(uCelestial.xy);
  // 横向再压一道：桌面 16:9 上正好等价于原来的 1.35，光斑略扁才有贴地感
  d.x *= 0.76;
  float glow = exp(-dot(d, d) / 0.024) * uCelestial.z;
  return col + uCelestialTint * glow * 0.42;
}`

// 云：两层值噪声叠出云团，再乘一层极低频团簇遮罩（让云成片出现、中间留出晴空）。
// 天空层用它选字形，合成层用同一份密度把柔和的云体压进底色——
// 格子层的 alpha 只能存字形序号，装不下「不透明度」，所以云的厚度只能走合成层。
export const CLOUDS = /* glsl */ `
uniform float uCloudDrift;  // 噪声域里已经漂了多远：CPU 侧积分，见 Engine.tick
uniform vec3 uCloudColor;
uniform vec3 uCloudSeed;   // xy: 噪声域随机偏移, z: 阈值抖动（每次打开换个云型）

float cloudNoise(vec2 p) {
  return vnoise(p) * 0.70 + vnoise(p * 2.2 + vec2(7.3, 1.7)) * 0.30;
}

// 云的可见高度上限（归一化到屏幕）：由地平线决定，引擎每帧写一次。
// 贴到地平线的那一段必须淡到 0，否则会在天地交界处切出一条直线。
uniform float uCloudRim;
// 云线处的噪声纵坐标：云场按「天空占比」铺满 uCloudRim，天空变高变矮时整片云跟着伸缩
#define CLOUD_SPAN 2.31

// 漂移量只能来自 uCloudDrift（一个累计量），不能写成 uTime × 风速：
// 那样风速一变，整片云就按已经过去的时间倍数瞬移出去（自动风一换向就是一屏）。
// 天顶走满速、越靠地平线越慢：云按层错开走，纵深感就是这么来的。
//
// 远近两层必须是**两块各自刚性平移的场**，按高度交叉淡入。
// 老写法是让同一个场按高度错速：drift = uCloudDrift * mix(1.0, 0.45, ph)，
// 这在噪声域里是一次随高度线性变化的剪切，而剪切量 = 0.55 × 累计漂移，
// 只增不减——跑上几个小时，上下两端的水平错位就攒到几十个格，
// 云被斜着抹开，看起来就是「越跑越扁越拉越长」。
// 现在错速只体现在两层各自的平移速度上，任何一层都不会被剪切。
// x: 覆盖度 0..1，y: 云顶受光程度 -1..1
vec2 cloudAt(vec2 nv) {
  // 纵向先归一化到「天空占比」：0 = 天顶，1 = 云线。
  // 地平线一抬，云的形状与位置跟着整片天空一起缩上去，而不是留在原地被裁掉。
  float nn = nv.y / max(uCloudRim, 1e-3);
  float ph = smoothstep(0.0, 1.0, nn);
  // 噪声域横坐标跟着屏幕宽高比走：否则竖屏上云被抻成一条条细竖带。
  // 漂移量在同一个噪声域里，所以它必须乘上同一个缩放（uCloudDrift 的单位是「屏宽」）。
  float asx = cloudScaleX();
  vec2 uv = vec2(nv.x * 6.0 * asx, nn * CLOUD_SPAN) + uCloudSeed.xy;
  vec2 cpNear = uv - vec2(uCloudDrift * 6.0 * asx, 0.0);      // 天顶这一侧：满速
  vec2 cpFar = uv - vec2(uCloudDrift * 2.7 * asx, 0.0);       // 贴地平线：0.45 × 速度
  float nNear = cloudNoise(cpNear);
  // 远层只留一层噪声：它本来就被空气透视和地平线淡出洗得很淡，多出来的高频看不见
  float n = mix(nNear, vnoise(cpFar), ph);
  float clump = smoothstep(0.36, 0.64, vnoise(vec2(cpNear.x * 0.35, cpNear.y * 0.45) + vec2(11.2, 4.4)));
  float lo = 0.52 - uCloudSeed.z * 0.07;
  float cov = smoothstep(lo, lo + 0.10, n) * clump;
  float nUp = cloudNoise(cpNear + vec2(0.0, 0.32));
  return vec2(cov, clamp((nNear - nUp) * 2.5, -1.0, 1.0));
}

// 把云压进底色。只跑在天空那一条带上，下面的麦田和天上的星都不用付这个钱。
vec3 cloudOver(vec3 bg, vec2 nv) {
  float nn = nv.y / max(uCloudRim, 1e-3);
  if (nn > 1.0) return bg;
  vec2 c = cloudAt(nv);
  if (c.x <= 0.002) return bg;
  // 云顶接光、云底压暗，只做明度差不去混白色：混白会让云发灏、脏。
  // 整体抬高一档：云是这一层里最亮的东西，压太低就成了一团灰。
  vec3 ink = uCloudColor * mix(1.0, 1.1, 0.5 + c.y * 0.5);
  // 云本身也带空气透视：往当下的天色靠，云和天空才连成一片而不是贴上去的一大块。
  // 但只掺一点点：掺多了云就洗成和天空同色的灰。
  ink = mix(ink, bg, 0.05);
  // 云只会把天压亮，不会压暗：天体柔光（尤其月亮那一圈）已经把这个角落照得比云色还亮时，
  // 「往云色混」其实就是把天压暗，满屏的云缘会变成一团团没来由的暗斑。
  ink = max(ink, bg);
  // 越低越淡，到地平线（CLOUD_RIM）时已经完全并进天色，不留切线
  // 0.563 / 1.0 是原来 0.2 / 0.355 在归一化坐标里的位置
  float fade = 1.0 - smoothstep(0.563, 1.0, nn);
  return mix(bg, ink, c.x * 0.68 * fade);
}`
