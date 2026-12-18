// CRT 后期：单独一趟全屏合成，只在开关打开时参与渲染。
//
// 顺序：ASCII 合成先写进 sceneRT（全分辨率 RT），再抽出亮部做 1/4 分辨率 Bloom，
// 最后合并 sceneRT + Bloom 并套上 CRT 后期（桶形畸变 / 色散 / 噪点 / 回扫横纹 /
// RGB 荧光粉荫罩 / 去饱和 / 对比度 / 亮度 / 闪烁）。开关关闭时这一整段不跑，
// ASCII 仍然直接画到屏幕，不产生额外 RT 与采样开销。

import * as THREE from 'three'
import { QUAD_VS } from './glsl'
import type { UniformMap } from './types'

/** Bloom 的宽高相对绘制缓冲的比例：1/4 尺寸（片元数 1/16），足够柔且几乎不耗 GPU */
export const CRT_BLOOM_SCALE = 0.25

/** CRT 各项参数：作为 settings.crtTune 对象持久化，并直接驱动 CRT uniform */
export interface CrtTuning {
  aberration: number
  jitter: number
  retrace: boolean
  dotMask: boolean
  brightness: number
  contrast: number
  desat: number
}

export const CRT_TUNING_DEFAULTS: CrtTuning = {
  aberration: 0.0005,
  jitter: 0.001,
  retrace: true,
  dotMask: true,
  brightness: 1.03,
  contrast: 1.0,
  desat: 0.2,
}

const TUNING_UNIFORMS: Record<keyof CrtTuning, keyof CrtUniforms> = {
  aberration: 'uCrtAberration',
  jitter: 'uCrtJitter',
  retrace: 'uCrtRetrace',
  dotMask: 'uCrtDotMask',
  brightness: 'uCrtBrightness',
  contrast: 'uCrtContrast',
  desat: 'uCrtDesat',
}

const EXTRACT_FS = /* glsl */ `
uniform sampler2D tScene;
uniform vec2 uSceneTexel;
uniform float uBloomThreshold;

void main() {
  // 在低分辨率 RT 上取 2×2 邻域求平均，避免只抽到单个高光像素造成闪烁
  vec2 t = uSceneTexel * 0.5;
  vec3 c = (
    texture(tScene, vUv + vec2(-t.x, -t.y)).rgb +
    texture(tScene, vUv + vec2( t.x, -t.y)).rgb +
    texture(tScene, vUv + vec2(-t.x,  t.y)).rgb +
    texture(tScene, vUv + vec2( t.x,  t.y)).rgb
  ) * 0.25;
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  float k = smoothstep(uBloomThreshold, uBloomThreshold + 0.3, l);
  gl_FragColor = vec4(c * k, 1.0);
}`

const BLUR_FS = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uStep;

void main() {
  // 9-tap 高斯（线性采样合并成 5 次纹理读取）
  vec3 c = texture(tSrc, vUv).rgb * 0.227027;
  c += (texture(tSrc, vUv + uStep * 1.384615).rgb + texture(tSrc, vUv - uStep * 1.384615).rgb) * 0.316216;
  c += (texture(tSrc, vUv + uStep * 3.230769).rgb + texture(tSrc, vUv - uStep * 3.230769).rgb) * 0.070270;
  gl_FragColor = vec4(c, 1.0);
}`

const CRT_FS = /* glsl */ `
uniform sampler2D tScene, tBloom;
uniform vec2 uRes;
uniform float uDpr;
uniform float uTime;
uniform float uCrtBarrel;      // 桶形畸变
uniform float uCrtCurvature;   // 曲率（与桶形畸变叠加）
uniform float uCrtAberration;  // 色散：红蓝通道左右错开（按 uv 计）
uniform float uCrtNoise;       // 静态噪点
uniform float uCrtTearing;     // 水平撕裂
uniform float uCrtGlow;        // Bloom 强度
uniform float uBloomThreshold; // 亮部抽取阈值
uniform float uCrtJitter;      // 垂直抖动
uniform bool uCrtRetrace;      // 回扫横纹
uniform bool uCrtDotMask;      // RGB 荧光粉荫罩
uniform float uCrtBrightness;
uniform float uCrtContrast;
uniform float uCrtDesat;       // 去饱和
uniform float uCrtFlicker;     // 闪烁
uniform float uCrtScan;        // 回扫横纹强度
uniform float uCrtSignalLoss;  // 信号丢失
uniform float uCrtWarm;        // 低亮场景的暖色底光（夜里 / 木屋窗户附近）

varying vec2 vUv;

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;

  // 桶形畸变：径向二次项；曲率只是同一个量的另一档强度，叠加即可
  vec2 centered = uv - 0.5;
  uv += centered * dot(centered, centered) * (uCrtBarrel + uCrtCurvature);
  // 垂直抖动 + 水平撕裂：信号不稳时画面会像这样轻微晃 / 撕
  uv.y += sin(uTime * 5.0) * uCrtJitter;
  uv.x += sin(uv.y * 10.0 + uTime * 2.0) * uCrtTearing;

  vec2 suv = clamp(uv, 0.0, 1.0);
  vec3 col = texture(tScene, suv).rgb;

  // 色散：只在开启时多读 R / B 两个通道（基础画面已经渲染好，纹理采样很便宜）
  if (uCrtAberration > 0.0) {
    vec2 off = vec2(uCrtAberration, 0.0);
    col.r = texture(tScene, clamp(uv + off, 0.0, 1.0)).r;
    col.b = texture(tScene, clamp(uv - off, 0.0, 1.0)).b;
  }

  // 低亮保护：夜里画面本来就很暗，给暗部一层极轻的暖底光，
  // 避免 CRT 后期把它压得更冷、更黑
  float sceneLum = dot(col, vec3(0.299, 0.587, 0.114));
  float night = 1.0 - smoothstep(0.04, 0.32, sceneLum);
  col += uCrtWarm * night * vec3(1.0, 0.74, 0.48);

  // 真实 Bloom：亮部在 1/4 分辨率 RT 里模糊后叠回来。
  // 白色 / 冷色高光走冷绿荧光；偏暖的高光（木屋窗户、晚霞）保留暖色，
  // 这样不会把屋里的灯光也染成一片冷绿
  vec3 bloom = texture(tBloom, suv).rgb;
  float warm = clamp((bloom.r - bloom.b) * 2.2, 0.0, 1.0);
  vec3 bloomTint = mix(vec3(0.95, 1.0, 0.97), vec3(1.08, 1.0, 0.88), warm);
  col += uCrtGlow * bloom * bloomTint;

  // 静态噪点
  col += (fract(sin(dot(uv, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * uCrtNoise;
  // 信号丢失：整屏缓慢扫过的细密明暗带
  col *= 1.0 - uCrtSignalLoss * abs(sin(uv.y * 50.0 + uTime * 10.0));

  // 回扫横纹：按 CSS 像素对齐（3 CSS px 一个周期），换分辨率密度一致。
  // 参考实现是 1.9 + intensity*sin，直接照搬会整屏过曝；这里围绕 1 做轻微调制。
  if (uCrtRetrace) {
    float cssY = gl_FragCoord.y / max(uDpr, 0.001);
    float scan = 0.5 + 0.5 * sin(cssY * 2.0943951 + uTime * 4.0);
    col *= 1.0 - uCrtScan * 0.10 * scan;
  }

  // RGB 荧光粉荫罩：按设备像素排成三色周期，幅度很轻，只给亮部一点显像管的色边
  if (uCrtDotMask) {
    float phase = gl_FragCoord.x * 2.0943951;
    vec3 triad = vec3(
      1.0 + 0.06 * cos(phase),
      1.0 + 0.06 * cos(phase - 2.0943951),
      1.0 + 0.06 * cos(phase + 2.0943951)
    );
    col *= triad;
  }

  // 去饱和 -> 对比度 -> 亮度 -> 闪烁；亮部少去饱和，保留荧光色的鲜度
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(lum), col, 1.0 - uCrtDesat * (1.0 - smoothstep(0.55, 0.95, lum)));
  col = (col - 0.5) * uCrtContrast + 0.5;
  col *= uCrtBrightness;
  // 8Hz 轻微闪烁（显式频率，避免跟着帧率节拍显得跳）
  col *= 1.0 + uCrtFlicker * sin(uTime * 50.2655);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`

export interface CrtUniforms extends UniformMap {
  tScene: { value: THREE.Texture | null }
  tBloom: { value: THREE.Texture | null }
  uRes: { value: THREE.Vector2 }
  uDpr: { value: number }
  uCrtBarrel: { value: number }
  uCrtCurvature: { value: number }
  uCrtAberration: { value: number }
  uCrtNoise: { value: number }
  uCrtTearing: { value: number }
  uCrtGlow: { value: number }
  uBloomThreshold: { value: number }
  uCrtJitter: { value: number }
  uCrtRetrace: { value: boolean }
  uCrtDotMask: { value: boolean }
  uCrtBrightness: { value: number }
  uCrtContrast: { value: number }
  uCrtDesat: { value: number }
  uCrtFlicker: { value: number }
  uCrtScan: { value: number }
  uCrtSignalLoss: { value: number }
  uCrtWarm: { value: number }
  [key: string]: THREE.IUniform
}

export interface CrtPass {
  enabled: boolean
  sceneRT: THREE.WebGLRenderTarget
  bloomA: THREE.WebGLRenderTarget
  bloomB: THREE.WebGLRenderTarget
  uniforms: CrtUniforms
  setEnabled(on: boolean): void
  setTuning(tuning: Partial<CrtTuning>): void
  setSize(res: THREE.Vector2, dpr: number): void
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void
  dispose(): void
}

export function makeCrtPass(U: UniformMap): CrtPass {
  const uniforms: CrtUniforms = {
    ...U,
    tScene: { value: null },
    tBloom: { value: null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uDpr: { value: 1 },
    // 效果很轻、观感有限的基础参数固定成常量，不再暴露设置项
    uCrtBarrel: { value: 0.001 },
    uCrtCurvature: { value: 0.002 },
    uCrtNoise: { value: 0.001 },
    uCrtTearing: { value: 0.00012 },
    uCrtFlicker: { value: 0.01 },
    uCrtSignalLoss: { value: 0.02 },
    uBloomThreshold: { value: 0.65 },
    uCrtGlow: { value: 0.45 },
    uCrtScan: { value: 0.6 },
    uCrtWarm: { value: 0.018 },
    uCrtAberration: { value: CRT_TUNING_DEFAULTS.aberration },
    uCrtJitter: { value: CRT_TUNING_DEFAULTS.jitter },
    uCrtRetrace: { value: CRT_TUNING_DEFAULTS.retrace },
    uCrtDotMask: { value: CRT_TUNING_DEFAULTS.dotMask },
    uCrtBrightness: { value: CRT_TUNING_DEFAULTS.brightness },
    uCrtContrast: { value: CRT_TUNING_DEFAULTS.contrast },
    uCrtDesat: { value: CRT_TUNING_DEFAULTS.desat },
  }

  const makeScene = (material: THREE.ShaderMaterial) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
    mesh.frustumCulled = false
    const scene = new THREE.Scene()
    scene.add(mesh)
    return scene
  }

  const extractMat = new THREE.ShaderMaterial({
    uniforms: {
      tScene: { value: null },
      uSceneTexel: { value: new THREE.Vector2(1, 1) },
      uBloomThreshold: { value: 0.65 },
    },
    vertexShader: QUAD_VS,
    fragmentShader: EXTRACT_FS,
    depthTest: false,
    depthWrite: false,
  })
  const blurMat = new THREE.ShaderMaterial({
    uniforms: {
      tSrc: { value: null },
      uStep: { value: new THREE.Vector2(1, 0) },
    },
    vertexShader: QUAD_VS,
    fragmentShader: BLUR_FS,
    depthTest: false,
    depthWrite: false,
  })
  const postMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: QUAD_VS,
    fragmentShader: CRT_FS,
    depthTest: false,
    depthWrite: false,
  })
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  const extractScene = makeScene(extractMat)
  const blurScene = makeScene(blurMat)
  const postScene = makeScene(postMat)

  const makeRT = () =>
    new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    })
  const sceneRT = makeRT()
  const bloomA = makeRT()
  const bloomB = makeRT()
  const targetRes = new THREE.Vector2(1, 1)

  const applySize = () => {
    sceneRT.setSize(Math.max(1, Math.round(targetRes.x)), Math.max(1, Math.round(targetRes.y)))
    const bw = Math.max(1, Math.round(targetRes.x * CRT_BLOOM_SCALE))
    const bh = Math.max(1, Math.round(targetRes.y * CRT_BLOOM_SCALE))
    bloomA.setSize(bw, bh)
    bloomB.setSize(bw, bh)
  }

  const pass: CrtPass = {
    enabled: false,
    sceneRT,
    bloomA,
    bloomB,
    uniforms,
    setEnabled(on) {
      pass.enabled = !!on
      // 关闭时不分配全分辨率 RT；第一次打开时才按当前尺寸创建
      if (pass.enabled) applySize()
    },
    setTuning(tuning) {
      for (const key of Object.keys(tuning) as (keyof CrtTuning)[]) {
        const value = tuning[key]
        if (value === undefined) continue
        const name = TUNING_UNIFORMS[key]
        if (name) uniforms[name].value = value
      }
      extractMat.uniforms.uBloomThreshold.value = uniforms.uBloomThreshold.value
    },
    setSize(res, dpr) {
      targetRes.copy(res)
      uniforms.uRes.value.copy(res)
      uniforms.uDpr.value = dpr
      extractMat.uniforms.uSceneTexel.value.set(1 / Math.max(1, res.x), 1 / Math.max(1, res.y))
      extractMat.uniforms.uBloomThreshold.value = uniforms.uBloomThreshold.value
      if (pass.enabled) applySize()
    },
    render(renderer, scene, cam) {
      // 1. ASCII 场景 -> 全分辨率 RT
      renderer.setRenderTarget(sceneRT)
      renderer.render(scene, cam)
      // 2. 抽亮部 + 降采样 -> 1/4 分辨率
      extractMat.uniforms.tScene.value = sceneRT.texture
      renderer.setRenderTarget(bloomA)
      renderer.render(extractScene, camera)
      // 3. 横向模糊 A -> B
      blurMat.uniforms.tSrc.value = bloomA.texture
      blurMat.uniforms.uStep.value.set(1 / bloomA.width, 0)
      renderer.setRenderTarget(bloomB)
      renderer.render(blurScene, camera)
      // 4. 纵向模糊 B -> A
      blurMat.uniforms.tSrc.value = bloomB.texture
      blurMat.uniforms.uStep.value.set(0, 1 / bloomB.height)
      renderer.setRenderTarget(bloomA)
      renderer.render(blurScene, camera)
      // 5. 合并场景 + Bloom 并套 CRT 后期 -> 屏幕
      uniforms.tScene.value = sceneRT.texture
      uniforms.tBloom.value = bloomA.texture
      renderer.setRenderTarget(null)
      renderer.render(postScene, camera)
    },
    dispose() {
      sceneRT.dispose()
      bloomA.dispose()
      bloomB.dispose()
      extractMat.dispose()
      blurMat.dispose()
      postMat.dispose()
    },
  }
  return pass
}
