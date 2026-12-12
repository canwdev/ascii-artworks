// 天空层：一格一个片元，渐变 + 云 + 远山全部在着色器里算完，
// 同时把该格该画哪个字形写进 alpha 通道。

import * as THREE from 'three'
import { QUAD_VS, HASH, SKYGRAD } from './glsl'
import type { UniformMap } from './types'

const SKY_FS = /* glsl */ `
uniform vec2 uGrid;
uniform float uCols, uRows, uHorizon, uTime, uWindSpeed;
uniform vec3 uCloudColor, uHillColor;
uniform float uCloudG[6];
uniform float uHillTopA, uHillTopB, uHillBody;
varying vec2 vUv;

${HASH}
${SKYGRAD}

void main() {
  vec2 fc = floor(gl_FragCoord.xy);
  float col = fc.x;
  float row = uRows - 1.0 - fc.y;         // 0 在顶部，与原版行列一致
  float nx = (col + 0.5) / uCols;
  float ny = (row + 0.5) / uRows;

  vec3 base = celestialGlowAt(skyGrad(ny), vec2(nx, ny));
  vec3 rgb = base;
  float gid = 0.0;                        // 0 = 空格

  if (row < uHorizon && ny > 0.03 && ny < 0.35) {
    float drift = nx - uTime * 0.012 * uWindSpeed;
    float cn = sin(drift * 14.0 + ny * 9.0) + cos(drift * 23.0 - ny * 15.0) * 0.6;
    if (cn > 0.86) {
      float d = clamp((cn - 0.86) / 0.45, 0.0, 1.0);
      gid = uCloudG[int(floor(d * 5.0))];
      // 云层向地平线逐渐变薄、变亮，接住参考图里那种被光照透的云
      float fade = clamp((0.35 - ny) / 0.2, 0.0, 1.0);
      rgb = mix(base, uCloudColor, (0.4 + d * 0.42) * (0.55 + 0.45 * fade));
    }
  }

  if (row <= uHorizon) {
    float hillH = floor(sin(nx * 7.2 + 0.6) * 1.6 + cos(nx * 15.0 - 1.2) * 0.9 + 1.8 + 0.5);
    float topRow = uHorizon - max(0.0, hillH);
    if (row >= topRow) {
      gid = (row == topRow) ? (mod(col, 2.0) < 0.5 ? uHillTopA : uHillTopB) : uHillBody;
      rgb = mix(base, uHillColor, 0.9);
      // 山顶接一点地平线辉光，免得远山和天空之间出现硬边
      rgb = mix(rgb, base, clamp(1.0 - (row - topRow) / 4.0, 0.0, 1.0) * 0.16);
    }
  }

  gl_FragColor = vec4(rgb, gid / 255.0);
}`

export interface SkyPass {
  scene: THREE.Scene
  camera: THREE.OrthographicCamera
  mesh: THREE.Mesh
  material: THREE.ShaderMaterial
}

export function makeSky(U: UniformMap): SkyPass {
  const material = new THREE.ShaderMaterial({
    uniforms: U,
    vertexShader: QUAD_VS,
    fragmentShader: SKY_FS,
    depthTest: false,
    depthWrite: false,
  })
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(mesh)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  return { scene, camera, mesh, material }
}
