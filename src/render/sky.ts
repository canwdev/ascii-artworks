// 天空层：一格一个片元，渐变 + 云 + 远山全部在着色器里算完，
// 同时把该格该画哪个字形写进 alpha 通道。

import * as THREE from 'three'
import { QUAD_VS, ASPECT, HASH, SKYGRAD, CLOUDS } from './glsl'
import type { UniformMap } from './types'

const SKY_FS = /* glsl */ `
uniform vec2 uGrid;
uniform float uCols, uRows, uHorizon;
uniform vec3 uHillColor;
uniform float uCloudG[6];
uniform float uHillTopA, uHillTopB, uHillBody;
// 远山不再是一道写死的正弦：主频 / 相位 / 峰高都由种子给，
// 于是每次打开的山不一定是同一座（偶尔还会是一座几乎躺平的矮山）。
uniform vec4 uHillSeed;   // x: 主频, y: 主相位, z: 次频, w: 次相位
uniform float uHillAmp;
uniform float uHillBase;
varying vec2 vUv;

${ASPECT}
${HASH}
${SKYGRAD}
${CLOUDS}

void main() {
  vec2 fc = floor(gl_FragCoord.xy);
  float col = fc.x;
  float row = uRows - 1.0 - fc.y;         // 0 在顶部，与原版行列一致
  float nx = (col + 0.5) / uCols;
  float ny = (row + 0.5) / uRows;

  vec3 base = celestialGlowAt(skyGrad(vec2(nx, ny)), vec2(nx, ny));
  // 云体（厚薄）交给合成层，这里只负责在云厚的地方插字形，
  // 于是云既有柔和的体积，又留一层 ASCII 纹理。
  vec3 rgb = cloudOver(base, vec2(nx, ny));
  float gid = 0.0;                        // 0 = 空格

  if (row < uHorizon) {
    // 只在云的边缘撒一圈字形：云芯交给柔和的云体，被大字块盖住的云又像横线又像脏点。
    // 贴近地平线的那几行不再出字，否则云体淡掉了、字还浮在天地交界处。
    vec2 cloud = cloudAt(vec2(nx, ny));
    if (cloud.x > 0.05 && cloud.x < 0.46 && ny < uCloudRim - 0.06) {
      float q = cloud.x / 0.46;
      gid = uCloudG[q < 0.4 ? 0 : (q < 0.75 ? 2 : 3)];
      // 云缘的字形只把这一格再提亮一档：往云色混在天体柔光里会把格子压暗，成了天上的暗点
      rgb += max(uCloudColor * 1.03 - rgb, 0.0) * 0.18;
    }
  }

  if (row <= uHorizon) {
    // 远山只是地平线上的一层雾中剪影：峰高收短，着墨也压到六成以下
    float hillH = floor(
      sin(nx * uHillSeed.x + uHillSeed.y) * uHillAmp +
      cos(nx * uHillSeed.z + uHillSeed.w) * uHillAmp * 0.6 +
      uHillBase + 0.5
    );
    float topRow = uHorizon - max(0.0, hillH);
    if (row >= topRow) {
      gid = (row == topRow) ? (mod(col, 2.0) < 0.5 ? uHillTopA : uHillTopB) : uHillBody;
      rgb = mix(base, uHillColor, 0.46);
      // 空气透视：越靠山脊越接近天空，整座山不再是一块实心包边
      float haze = clamp(1.0 - (row - topRow) / 5.0, 0.0, 1.0);
      rgb = mix(rgb, base, 0.34 + haze * 0.24);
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
