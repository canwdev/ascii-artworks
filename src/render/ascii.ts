// 合成层：整屏一次绘制。每个片元只做三件事——
// 找到自己属于哪一格、查这一格该画哪个字形、按图集采样上色。
// 原版这里是每帧 9.4k 次 fillText + 8k 次 shadowBlur 状态切换。
//
// 天色 / 云 / 天体柔光不在这里算：它们是逐像素噪声，已经在 background.ts 那张
// 低分辨率 RT 里画好了（1/2 尺寸、1/3 帧率），这里只做一次双线性采样。

import * as THREE from 'three'
import { QUAD_VS, ASPECT, HASH } from './glsl'
import type { Atlas } from './atlas'
import { MAX_GLOW_SOURCES } from './types'
import type { Grid, UniformMap } from './types'

// 烟柱：像素级柔和的烟团，和天空的云共用同一套噪声。
// 不走字符——烟本身是软的，按格子出字只会变成一串脏点；
// 这里在合成之后按像素叠加，所以边缘是真的柔和，也没有格子的方块感。
const SMOKE = /* glsl */ `
uniform vec2 uSmokeBase;     // 烟囱口：x 从左、y 从上（都是 0..1）
uniform float uSmokeLen;     // 柱高（占屏高）
uniform float uSmokeDrift;   // 柱顶的水平偏移（占屏宽，跟着风）
uniform float uSmokeWidth;   // 烟囱口处的半宽（占屏宽）
uniform float uSmokeDensity; // 0 = 不画
uniform vec3 uSmokeColor;
uniform float uSmokePhase;   // 噪声域的推进量（缓慢往上漂）
uniform float uSmokeBend;    // 弯折指数：无风时先竖直再弯，大风时一路斜出去
uniform float uSmokeTurb;    // 0..1 湍流：风越大，边缘越碎、内部越花

// 一团烟的覆盖度：横向包络 × 纵向出生 / 消散 × 噪声团块。
// 噪声域跟着柱子走（v 向上、hx 横向），烟团才是圆的，不会被屏幕比例拉长。
float smokeAt(vec2 nv) {
  if (uSmokeLen <= 1e-4) return 0.0;
  float v = (uSmokeBase.y - nv.y) / uSmokeLen;   // 0 = 烟囱口，1 = 柱顶
  if (v < -0.04 || v > 1.25) return 0.0;
  float vv = clamp(v, 0.0, 1.0);
  // 弯折：无风（bend 大）时烟先竖直、到高处才歪；大风（bend 小）时贴着烟囱就斜出去
  float cx = uSmokeBase.x + uSmokeDrift * pow(vv, max(uSmokeBend, 0.6));
  // 风也把烟吹散：湍流越大，同一段烟摊得越宽
  float halfW = uSmokeWidth * (0.5 + 3.2 * vv) * (1.0 + 0.4 * uSmokeTurb);
  float dx = (nv.x - cx) * (uAspect / ASPECT_REF);
  float hx = dx / max(halfW, 1e-4);
  if (abs(hx) > 2.4) return 0.0;

  // 出生：刚出烟囱口的一小段；消散：柱顶化进天空
  float birth = smoothstep(-0.04, 0.1, v);
  float decay = 1.0 - smoothstep(0.42, 1.0, v);
  float envelope = birth * decay;
  if (envelope <= 0.001) return 0.0;

  // 噪声域：湍流越大，横向频率越高（烟团被撕得更碎）
  vec2 sp = vec2(hx * (1.45 + 0.55 * uSmokeTurb), vv * 3.2 - uSmokePhase);
  float body = vnoise(sp) * 0.62 + vnoise(sp * vec2(2.1, 1.7) + vec2(5.2, 1.3)) * 0.38;
  // 大风时再把一层高频揉进去，边缘起毛
  body = mix(body, vnoise(sp * 4.3 + vec2(2.7, 8.1)) * 0.6 + body * 0.4, 0.55 * uSmokeTurb);
  // 边缘扰动：两层噪声把轮廓线推来推去 —— 大起伏 + 小毛刺，而且走得比烟本身快
  // （wobPhase 是 uSmokePhase 的三倍多），边界一直在抖，不是一条平滑的腰线。
  float wobPhase = uSmokePhase * 3.4;
  float wob =
    vnoise(vec2(vv * 3.6 - wobPhase, uSmokeBase.x * 31.0 + 4.7)) - 0.5 +
    (vnoise(vec2(vv * 7.4 - wobPhase * 1.6, 11.3)) - 0.5) * 0.55;
  float edge = abs(hx) + wob * (0.55 + 0.5 * uSmokeTurb);
  // 轮廓：横向从中心往外淡，再让噪声把边缘咬碎
  float lateral = 1.0 - smoothstep(0.25, 1.0, edge);
  float fray = smoothstep(0.30, 0.72, body);
  // 烟柱中轴必须实心：噪声只在两侧和顶部起作用，
  // 否则柱身中间会随机冒出空洞，看着像烟断成两截。
  float core = 1.0 - smoothstep(0.12, 0.8, edge);
  return mix(fray, 1.0, core) * lateral * envelope;
}

// 全局光照滤镜：按天空当下的两种光给整幅画调色——
// 暗部（背光面、远田）往天光偏（偏冷的那片面光），亮部（穗尖、云、雪）往直射光偏。
// tint 在 CPU 侧已经按亮度归一化过（平均值 ≈ 1），所以只是「染色 + 微调对比」，
// 不会把整幅画提亮或压黑。
uniform vec3 uGradeShadow;  // 环境光（天光）色
uniform vec3 uGradeLight;   // 直射光（太阳 / 月亮）色
uniform float uGradeAmt;    // 0 = 不调色

vec3 gradeOver(vec3 c) {
  if (uGradeAmt <= 0.001) return c;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  float k = smoothstep(0.08, 0.9, l);
  vec3 tint = mix(uGradeShadow, uGradeLight, k);
  // 乘性染色（不是拉向某个颜色），暗部与亮部各走各的，中间调几乎不动
  return mix(c, c * tint, uGradeAmt);
}

// 木屋的灯：像素级的光晕，不走字符。
// 每一盏灯是一个点光源（窗格 / 木门 / 门灯），各自一圈高斯衰减再累加——
// 光是从玻璃里出来的，不是盖在整面墙后面的一个亮方块。
uniform vec3 uGlowSrc[${MAX_GLOW_SOURCES}]; // xy: 灯位置（归一化）, z: 半径（设备像素）
uniform int uGlowCount;
uniform vec3 uGlowColor;
uniform float uGlowAmt;  // 0 = 灯关着 / 白天

vec3 glowOver(vec3 c, vec2 nv) {
  if (uGlowAmt <= 0.002 || uGlowCount <= 0) return c;
  // 用设备像素量距离：任何宽高比下光斑都是圆的
  vec2 p = nv * uRes;
  float g = 0.0;
  for (int i = 0; i < ${MAX_GLOW_SOURCES}; i++) {
    if (i >= uGlowCount) break;
    vec3 src = uGlowSrc[i];
    float dd = length(p - src.xy * uRes) / max(src.z, 1.0);
    g += exp(-dd * dd * 2.8);
  }
  g *= uGlowAmt;
  if (g <= 0.003) return c;
  g = min(g, 1.0);
  // 只提亮、不糊色：先掺色再压一点点过曝，灯光才有一点「光晕溢出」的味道
  return c * (1.0 - 0.2 * g) + uGlowColor * g * 0.42;
}

vec3 smokeOver(vec3 c, vec2 nv) {
  if (uSmokeDensity <= 0.001) return c;
  float a = smokeAt(nv) * uSmokeDensity;
  if (a <= 0.002) return c;
  // 烟比云脏、也比云淡：按比例压向烟色，不直接盖成一块
  return mix(c, uSmokeColor, clamp(a, 0.0, 0.6));
}`

const ASCII_FS = /* glsl */ `
uniform sampler2D tCells, tAtlas, tBg;
uniform vec2 uCellPx, uGrid, uRes;
uniform float uAtlasPitch, uAtlasPad, uTileW, uTileH;
uniform float uDpr, uScan, uExposure, uLens;
uniform vec3 uVignette;

varying vec2 vUv;

${ASPECT}
${HASH}
${SMOKE}

void main() {
  // 镜头畸变：只沿竖直方向缩放，横坐标一个像素不动 —— 竖边永远笔直，
  // 左右两边不会被拽起来（那是径向畸变的毛病）。
  // 缩放量按抛物线取（浅圆弧）：中间 1:1，越靠边越弯，两端没有竖直切线。
  float aspect = uRes.x / uRes.y;
  vec2 p = (gl_FragCoord.xy / uRes - 0.5) * vec2(aspect, 1.0);
  float nx = clamp(p.x / (aspect * 0.5), -1.0, 1.0);
  float edge = nx * nx;                      // 0 在中间，1 在两边
  // 强度增益：滑块值按 1:1 画只有两三个像素的弯曲，看不出弧线。
  // 两侧不同档：凹（∪，很深的碗）要能拉满，允许到 1.8（两端纵向撑开约 2.8 倍）；
  // 凸（∩）保持 0.9，再大就会把天顶那一条抽出屏幕。
  float k = clamp(uLens * 3.0, -0.9, 1.8);
  // k > 0（凹）：压两端 → 两端撑开，地平线两端抬起、中间沉底，弧成 ∪；
  // k < 0（凸）：压中间 → 中间撑开，地平线中间拱起，弧成 ∩。
  // 缩放恒 ≤ 1，采样点永远落在画面内，不会把边缘拖出屏幕。
  float s = 1.0 / (1.0 + max(k, 0.0) * edge + max(-k, 0.0) * (1.0 - edge));
  vec2 q = vec2(p.x, p.y * s);
  q.x /= aspect;
  vec2 src = (q + 0.5) * uRes;              // 畸变后的设备像素坐标

  // 格子与图集都是整数像素，全部用整数运算 + texelFetch 精确取点，
  // 不做任何过滤——这样字形和浏览器直接 fillText 一样锐利。
  // 畸变只改「取哪一格 / 格内哪个像素」，格内偏移仍是整数，
  // 所以字不会发虚，只是靠边的那几列会被竖直拉长一点。
  ivec2 cellSize = ivec2(int(uCellPx.x), int(uCellPx.y));
  ivec2 sp = ivec2(floor(src));
  ivec2 cellI = clamp(sp / cellSize, ivec2(0), ivec2(uGrid) - 1);
  ivec2 localI = clamp(sp - cellI * cellSize, ivec2(0), cellSize - 1);

  vec2 cellUv = (vec2(cellI) + 0.5) / uGrid;
  vec4 texel = texture(tCells, cellUv);

  int idx = int(texel.a * 255.0 + 0.5);
  int ax = idx * int(uAtlasPitch) + int(uAtlasPad) + localI.x;
  int ay = int(uAtlasPad) + localI.y;
  float coverage = texelFetch(tAtlas, ivec2(ax, ay), 0).a;

  // 底色永远是那张竖直渐变（相当于原版每帧铺满的 fillRect），
  // 字符只是压在它上面的笔画——这样远处稀疏的麦秆才会透出底色。
  float row = uGrid.y - 1.0 - float(cellI.y);
  float ny = (row + 0.5) / uGrid.y;
  // 云体与天体柔光要按像素算，不能按格子算：格子层的 alpha 只能存字形序号，
  // 装不下「云有多厚」；这里用像素坐标才能出柔和的云，否则一整格就是一色块。
  // 用畸变后的坐标采样，云、天体柔光、地平线辉光才会跟着镜头一起弯。
  float nxPx = src.x / uRes.x;
  float nyPx = 1.0 - src.y / uRes.y;
  // 背景（天色 + 天体柔光 + 云）来自那张低分辨率 RT：双线性拉大，
  // 采样点用畸变后的坐标，云与辉光才跟着镜头一起弯。
  // 背景 RT 的 v 轴是 GL 的：v = 0 在画面**底**部（渲染目标的第一行），
  // 而这里的 nyPx 是从上往下量的，所以要翻一下。
  vec3 bg = texture(tBg, clamp(vec2(nxPx, 1.0 - nyPx), 0.0, 1.0)).rgb;
  vec3 col = mix(bg, clamp(texel.rgb, 0.0, 4.0), coverage);
  // 灯光的柔光先叠（它属于房子这一层），烟再压上来
  col = glowOver(col, vec2(nxPx, nyPx));
  // 烟在最后叠：它是在房子前面往天上飘的一团软东西，不该被字形压住
  col = smokeOver(col, vec2(nxPx, nyPx));

  // 暗角：强度与范围由当前时刻决定（夜里更重、白天更轻）
  vec2 v = (gl_FragCoord.xy / uRes - 0.5) * vec2(1.15, 0.85);
  col *= 1.0 - uVignette.x * pow(clamp(dot(v, v) * uVignette.z, 0.0, 1.0), uVignette.y);

  // 天体高度带动的整体曝光：日出 / 日落压暗，正午与月上中天最亮
  col *= uExposure;

  // 光照滤镜放在曝光之后、扫描线之前：整幅画统一吃一次天光 / 直射光的染色
  col = gradeOver(col);

  // CRT 扫描线：每 3 个 CSS 像素压一条（原版是 360 次 fillRect）
  float line = mod(floor(gl_FragCoord.y / uDpr), 3.0);
  if (line < 1.0) col *= uScan;

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`

export interface AsciiUniforms extends UniformMap {
  tCells: { value: THREE.Texture | null }
  tAtlas: { value: THREE.Texture }
  tBg: { value: THREE.Texture | null }
  uCellPx: { value: THREE.Vector2 }
  uRes: { value: THREE.Vector2 }
  uAtlasPitch: { value: number }
  uAtlasPad: { value: number }
  uTileW: { value: number }
  uTileH: { value: number }
  uDpr: { value: number }
  uScan: { value: number }
  uLens: { value: number }
  uSmokeBase: { value: THREE.Vector2 }
  uSmokeLen: { value: number }
  uSmokeDrift: { value: number }
  uSmokeWidth: { value: number }
  uSmokeDensity: { value: number }
  uSmokeColor: { value: THREE.Color }
  uSmokePhase: { value: number }
  uSmokeBend: { value: number }
  uSmokeTurb: { value: number }
  uGradeShadow: { value: THREE.Color }
  uGradeLight: { value: THREE.Color }
  uGradeAmt: { value: number }
  uGlowSrc: { value: THREE.Vector3[] }
  uGlowCount: { value: number }
  uGlowAmt: { value: number }
  uGlowColor: { value: THREE.Color }
}

export interface AsciiPass {
  scene: THREE.Scene
  camera: THREE.OrthographicCamera
  mesh: THREE.Mesh
  material: THREE.ShaderMaterial
  uniforms: AsciiUniforms
  setSize(res: THREE.Vector2, cellPx: THREE.Vector2, grid: Grid): void
  setSource(texture: THREE.Texture | null): void
  setBackground(texture: THREE.Texture | null): void
  setAtlas(atlas: Atlas): void
}

export function makeAsciiPass(U: UniformMap, atlas: Atlas): AsciiPass {
  const uniforms: AsciiUniforms = {
    ...U,
    tCells: { value: null },
    tAtlas: { value: atlas.texture },
    tBg: { value: null },
    uCellPx: { value: new THREE.Vector2(1, 1) },
    uRes: { value: new THREE.Vector2(1, 1) },
    uAtlasPitch: { value: atlas.pitch },
    uAtlasPad: { value: atlas.pad },
    uTileW: { value: atlas.tileW },
    uTileH: { value: atlas.tileH },
    uDpr: { value: 1 },
    uScan: { value: 0.92 },
    // 镜头畸变强度：>0 = 凹（碗形，地平线中间下沉），<0 = 凸（中间鼓起）
    uLens: { value: 0.16 },
    uSmokeBase: { value: new THREE.Vector2(0.5, 0.5) },
    uSmokeLen: { value: 0 },
    uSmokeDrift: { value: 0 },
    uSmokeWidth: { value: 0.01 },
    uSmokeDensity: { value: 0 },
    uSmokeColor: { value: new THREE.Color(1, 1, 1) },
    uSmokePhase: { value: 0 },
    uSmokeBend: { value: 2 },
    uSmokeTurb: { value: 0 },
    uGradeShadow: { value: new THREE.Color(1, 1, 1) },
    uGradeLight: { value: new THREE.Color(1, 1, 1) },
    uGradeAmt: { value: 0 },
    uGlowSrc: { value: Array.from({ length: MAX_GLOW_SOURCES }, () => new THREE.Vector3(0, 0, 1)) },
    uGlowCount: { value: 0 },
    uGlowAmt: { value: 0 },
    uGlowColor: { value: new THREE.Color(1, 0.9, 0.75) },
  }
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: QUAD_VS,
    fragmentShader: ASCII_FS,
    depthTest: false,
    depthWrite: false,
  })
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(mesh)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

  return {
    scene,
    camera,
    mesh,
    material,
    uniforms,
    setSize(res, cellPx, grid) {
      uniforms.uRes.value.copy(res)
      uniforms.uCellPx.value.copy(cellPx)
      uniforms.uGrid.value.set(grid.cols, grid.rows)
    },
    setSource(texture) {
      uniforms.tCells.value = texture
    },
    setBackground(texture) {
      uniforms.tBg.value = texture
    },
    setAtlas(next) {
      uniforms.tAtlas.value = next.texture
      uniforms.uAtlasPitch.value = next.pitch
      uniforms.uAtlasPad.value = next.pad
      uniforms.uTileW.value = next.tileW
      uniforms.uTileH.value = next.tileH
    },
  }
}
