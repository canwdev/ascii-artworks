// 背景层：天色渐变 + 天体柔光 + 云，渲到一张**低分辨率**的 RT。
//
// 这三样是画面里唯一「逐像素求噪声」的东西（cloudAt 每像素 4 次 vnoise ≈ 60 次 hash），
// 也是原来全屏合成 pass 里最贵的一段。但它们都是平滑、低频、慢变的：
// 放到 1/2 分辨率的 RT 上按 1/3 帧率重画，合成层只做一次双线性采样，
// 云的体积、天色的分层、天体那圈柔光都看不出去差别。
//
// 留在全分辨率上的：字形（图集取点，必须整数像素）、扫描线（每 3 CSS px 一条）、
// 暗角、曝光、光照滤镜——这些都便宜，而且糊了会露馅。

import * as THREE from 'three'
import { QUAD_VS, ASPECT, HASH, SKYGRAD, CLOUDS } from './glsl'
import type { UniformMap } from './types'

/** 背景 RT 相对绘制缓冲的尺寸比（0.5 = 长宽各一半，片元数 1/4） */
export const BG_SCALE = 0.5
/** 背景层多少帧重画一次：云 / 天色都是慢变量，10Hz 的更新已经绰绰有余 */
export const BG_EVERY = 3

const BG_FS = /* glsl */ `
uniform vec2 uBgRes;

${ASPECT}
${HASH}
${SKYGRAD}
${CLOUDS}

void main() {
  // 归一化坐标（y 从上往下，与合成层里的 nxPx / nyPx 同一套口径）
  vec2 nv = vec2(gl_FragCoord.x / uBgRes.x, 1.0 - gl_FragCoord.y / uBgRes.y);
  gl_FragColor = vec4(cloudOver(celestialGlowAt(skyGrad(nv), nv), nv), 1.0);
}`

export interface BackgroundPass {
  scene: THREE.Scene
  camera: THREE.OrthographicCamera
  mesh: THREE.Mesh
  material: THREE.ShaderMaterial
  uniforms: { uBgRes: { value: THREE.Vector2 } } & UniformMap
  setSize(res: THREE.Vector2): void
}

export function makeBackground(U: UniformMap): BackgroundPass {
  const uniforms = { ...U, uBgRes: { value: new THREE.Vector2(1, 1) } }
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: QUAD_VS,
    fragmentShader: BG_FS,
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
    setSize(res) {
      uniforms.uBgRes.value.copy(res)
    },
  }
}
