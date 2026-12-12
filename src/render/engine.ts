// 渲染引擎：一张 cols×rows 的 cell RT + 一次全屏合成。
// 整场与屏幕分辨率解耦：4K 也只是多几次实例化，不会多出几万次文本绘制。

import * as THREE from 'three'
import { buildAtlas, CLOUD_CHARS, HILL_TOP_CHARS } from './atlas'
import type { Atlas } from './atlas'
import { makeSky } from './sky'
import type { SkyPass } from './sky'
import { makeField } from './field'
import type { FieldPass } from './field'
import { makeSprites } from './sprites'
import type { SpriteLayer } from './sprites'
import { makeAsciiPass } from './ascii'
import type { AsciiPass } from './ascii'
import { createEntities, celestialArc } from './entities'
import type { Entities } from './entities'
import {
  SEASONS,
  SEASON_KEYS,
  LIGHT_HOURS,
  cloneSeasonLight,
  interpolatePalette,
  gradientStops,
  lightAt,
  mixColor,
  lerp,
} from '../state/palette'
import type { Palette, RGB, Season, SeasonKey } from '../state/palette'
import { clockHour } from '../state/auto'
import { GOLDEN_MINOR } from './framing'
import type { CelestialMode, LightSetting } from '../state/config'
import type { GlyphIndex, Grid, RenderCtx } from './types'

declare global {
  interface Window {
    __anemoi?: AnemoiEngine
  }
}

const FONT_STACK = '"JetBrains Mono", "Fira Code", "SF Mono", "Cascadia Code", Consolas, monospace'

function measureCell(fontSize: number): { cellW: number; cellH: number } {
  const probe = document.createElement('canvas').getContext('2d')
  if (!probe) throw new Error('2D canvas context unavailable')
  probe.font = `${fontSize}px ${FONT_STACK}`
  const metrics = probe.measureText('M')
  return {
    cellW: Math.max(6, metrics.width * 1.04),
    cellH: Math.max(10, fontSize * 1.18),
  }
}

function makeUniforms(atlas: Atlas) {
  return {
    uTime: { value: 0 },
    uGrid: { value: new THREE.Vector2(1, 1) },
    uCols: { value: 1 },
    uRows: { value: 1 },
    uHorizon: { value: 1 },
    uWindSpeed: { value: 1 },
    uWaveAmp: { value: 1.1 },
    uWindMul: { value: 1 },
    uAmpMul: { value: 1 },
    uStiff: { value: 1 },
    uSparsity: { value: 0.06 },
    uPointer: { value: new THREE.Vector4(-1, -1, 0, 0) },
    uRipples: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uRippleCount: { value: 0 },
    uStops: { value: Array.from({ length: 8 }, () => new THREE.Vector3()) },
    uHorizonGlow: { value: new THREE.Vector3(1, 1, 1) },
    uGlowStrength: { value: 0 },
    uGlowY: { value: GOLDEN_MINOR },
    // 天体：xy 归一化位置，z 柔光强度；再带一个光色与一个整体曝光
    uCelestial: { value: new THREE.Vector3(0.5, 0.2, 0) },
    uCelestialTint: { value: new THREE.Vector3(1, 0.94, 0.8) },
    uExposure: { value: 1 },
    uCloudColor: { value: new THREE.Vector3(1, 1, 1) },
    // 云的随机种子：每次打开页面换一套云型（阈值也抖一点，云量随之变化）
    uCloudSeed: {
      value: new THREE.Vector3(Math.random() * 64, Math.random() * 64, Math.random()),
    },
    uHillColor: { value: new THREE.Vector3(0.2, 0.2, 0.2) },
    uWheatShadow: { value: new THREE.Vector3(0.2, 0.1, 0.05) },
    uWheatBase: { value: new THREE.Vector3(0.8, 0.5, 0.2) },
    uWheatCrest: { value: new THREE.Vector3(1, 0.9, 0.5) },
    uWheatLight: { value: new THREE.Vector3(1, 0.95, 0.8) },
    uCloudG: { value: [0, 0, 0, 0, 0, 0] },
    uHillTopA: { value: 0 },
    uHillTopB: { value: 0 },
    uHillBody: { value: 0 },
    uHeads: { value: new Float32Array(6) },
    uHeadCount: { value: 5 },
    uStalks: { value: new Float32Array(4) },
    uStalkCount: { value: 4 },
    uStrokeBase: { value: atlas.strokeBase },
    // 暗角：x = 强度，y = 衰减指数，z = 范围。随时刻连续变化
    uVignette: { value: new THREE.Vector3(0.14, 1.6, 2.4) },
  }
}

type EngineUniforms = ReturnType<typeof makeUniforms>

export class AnemoiEngine {
  readonly canvas: HTMLCanvasElement
  readonly renderer: THREE.WebGLRenderer
  atlas: Atlas
  entities: Entities
  U: EngineUniforms

  sky: SkyPass
  turbine: SpriteLayer
  field: FieldPass
  sprites: SpriteLayer
  ascii: AsciiPass
  cellRT: THREE.WebGLRenderTarget

  seasonKey: SeasonKey
  lightMode: LightSetting
  season: Season
  celestial: CelestialMode
  manualHour: number
  windSpeed: number
  waveAmp: number
  fontSize: number
  paused: boolean
  showTurbine: boolean
  hour: number // 实际渲染用的时刻：切挡位时会自己滑过去
  time: number
  dpr: number
  frame: number
  grid: Grid
  glyphIndex: GlyphIndex

  palette: Palette
  stops: RGB[]

  cellW: number
  cellH: number
  cssW: number
  cssH: number

  pointer: { x: number; y: number; vx: number; active: boolean }
  exposure: number
  glowAmt: number
  lastTs: number
  rafId: number
  backList: number[]
  frontList: number[]
  private _atlasKey: string
  private _cleanup: () => void
  // 光影：时刻自己缓动，调色板由时刻算出来；换季另有一套淡入
  private _targetHour: number
  private _paletteHour: number
  private _prevSeason: SeasonKey
  private _seasonT: number
  private _pushedExposure: number
  // 面板配色的去重 key：调色板每帧都会重算，色值没变就不碰 DOM
  private _themeKey: string

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    })
    this.renderer.autoClear = false

    this.atlas = buildAtlas({ tileW: 9, tileH: 16, fontPx: 14 })
    this._atlasKey = ''
    this.entities = createEntities()

    this.seasonKey = 'autumn'
    this.lightMode = 'auto'
    this.manualHour = 17.2
    this.season = SEASONS[this.seasonKey]
    this.windSpeed = 0.5
    this.waveAmp = 1.1
    this.fontSize = 14
    this.paused = false
    this.showTurbine = true
    this.celestial = 'auto'
    this.hour = clockHour()
    this.time = 0
    this.dpr = 1
    this.frame = 0
    this.grid = { cols: 1, rows: 1, horizonRow: 1 }

    const glyphIdx = (ch: string) => this.atlas.glyphOf(ch)
    const glyphIndex: GlyphIndex = {}
    for (const ch of this.atlas.chars) glyphIndex[ch] = glyphIdx(ch)
    this.glyphIndex = glyphIndex

    this.U = makeUniforms(this.atlas)

    this.sky = makeSky(this.U)
    this.turbine = makeSprites(this.U)
    this.field = makeField(this.U, this.grid)
    this.sprites = makeSprites(this.U)
    this.ascii = makeAsciiPass(this.U, this.atlas)

    this.cellRT = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
    })
    this.ascii.setSource(this.cellRT.texture)

    this.palette = cloneSeasonLight(this.seasonKey, lightAt(this.hour))
    this.stops = gradientStops(this.palette)
    this._targetHour = this.hour
    this._paletteHour = this.hour
    this._prevSeason = this.seasonKey
    this._seasonT = 1
    this._pushedExposure = -1
    this._themeKey = ''

    this.pointer = { x: -1, y: -1, vx: 0, active: false }
    this.exposure = 1
    this.glowAmt = 0
    this.lastTs = 0
    this.rafId = 0
    this.backList = []
    this.frontList = []
    this.cellW = 1
    this.cellH = 1
    this.cssW = 1
    this.cssH = 1
    this._cleanup = () => {}

    this.applyGlyphs()
    this.applyPaletteUniforms()
    this.resize()
    this.bindEvents()
  }

  /* ---------------- 布局 ---------------- */

  resize() {
    const w = window.innerWidth
    const h = window.innerHeight
    this.dpr = Math.min(window.devicePixelRatio || 1, 2)
    this.renderer.setPixelRatio(this.dpr)
    this.renderer.setSize(w, h, false)
    this.canvas.style.width = w + 'px'
    this.canvas.style.height = h + 'px'

    const { cellW: cssCellW, cellH: cssCellH } = measureCell(this.fontSize)
    const buf0 = this.renderer.getDrawingBufferSize(new THREE.Vector2())
    // 格子取整数设备像素：ASCII 合成层按整数格 texelFetch，字形才够锐
    const cellPxW = Math.max(5, Math.round(cssCellW * this.dpr))
    const cellPxH = Math.max(9, Math.round(cssCellH * this.dpr))
    const cols = Math.max(1, Math.ceil(buf0.x / cellPxW))
    const rows = Math.max(1, Math.ceil(buf0.y / cellPxH))
    // 地平线落在黄金分割线上：天空 38.2% / 田地 61.8%
    const horizonRow = Math.round(rows * GOLDEN_MINOR)

    this.cellW = cellPxW / this.dpr
    this.cellH = cellPxH / this.dpr
    this.cssW = w
    this.cssH = h
    this.grid = { cols, rows, horizonRow }

    this.U.uCols.value = cols
    this.U.uRows.value = rows
    this.U.uHorizon.value = horizonRow
    this.U.uGlowY.value = (horizonRow + 0.5) / rows
    this.U.uGrid.value.set(cols, rows)

    this.cellRT.setSize(cols, rows)
    this.field.rebuild(this.grid)
    this.entities.init(this.grid)
    this.ensureAtlas(cellPxW, cellPxH)

    this.ascii.setSize(buf0, new THREE.Vector2(cellPxW, cellPxH), this.grid)
    this.ascii.uniforms.uDpr.value = this.dpr
  }

  /* ---------------- 调色板 ---------------- */

  ensureAtlas(tileW: number, tileH: number) {
    const key = `${tileW}x${tileH}@${this.dpr}#${this.fontSize}`
    if (key === this._atlasKey) return
    this._atlasKey = key
    const old = this.atlas
    this.atlas = buildAtlas({ tileW, tileH, fontPx: Math.round(this.fontSize * this.dpr) })
    if (old) old.texture.dispose()
    this.ascii.setAtlas(this.atlas)
    this.applyGlyphs()
  }

  setSeason(key: string) {
    if (!isSeasonKey(key) || key === this.seasonKey) return
    // 从当下这张调色板淡入新季节，而不是直接换掉
    this._prevSeason = this.seasonKey
    this._seasonT = 0
    this.seasonKey = key
    this.season = SEASONS[key]
    this.applyGlyphs()
  }

  /** 光影模式：auto 跟真实时间、manual 跟滑块、其余是固定挡位 */
  setLightMode(mode: LightSetting) {
    this.lightMode = mode
  }

  /** 手动模式下的时刻（0..24 小数） */
  setHour(hour: number) {
    this.manualHour = Math.min(24, Math.max(0, hour))
  }

  applyGlyphs() {
    const heads = this.season.heads.map((ch) => this.atlas.glyphOf(ch))
    const stalks = this.season.stalks.map((ch) => this.atlas.glyphOf(ch))
    this.U.uHeads.value = Float32Array.from({ length: 6 }, (_, i) => heads[i % heads.length])
    this.U.uHeadCount.value = heads.length
    this.U.uStalks.value = Float32Array.from({ length: 4 }, (_, i) => stalks[i % stalks.length])
    this.U.uStalkCount.value = stalks.length
    this.U.uCloudG.value = CLOUD_CHARS.map((ch) => this.atlas.glyphOf(ch))
    this.U.uHillTopA.value = this.atlas.glyphOf(HILL_TOP_CHARS[0])
    this.U.uHillTopB.value = this.atlas.glyphOf(HILL_TOP_CHARS[1])
    this.U.uHillBody.value = this.atlas.glyphOf('^')

    const accent = SEASONS[this.seasonKey].accent
    document.documentElement.style.setProperty('--accent', accent)
  }

  applyPaletteUniforms() {
    const raw = this.palette
    // 天体高度带动的曝光：只调制「受光量」，不改色相
    const lift = this.exposure
    const p: Palette =
      Math.abs(lift - 1) < 0.0005
        ? raw
        : {
            ...raw,
            lightBoost: raw.lightBoost * lift,
            fieldLift: raw.fieldLift * lift,
            wheatLight:
              lift >= 1
                ? mixColor(raw.wheatLight, [255, 255, 255], (lift - 1) * 1.4)
                : mixColor(raw.wheatLight, [26, 22, 18], (1 - lift) * 0.8),
          }
    const stops = gradientStops(p)
    this.stops = stops
    stops.forEach((c, i) => this.U.uStops.value[i].set(c[0] / 255, c[1] / 255, c[2] / 255))
    this.U.uCloudColor.value.set(p.cloudColor[0] / 255, p.cloudColor[1] / 255, p.cloudColor[2] / 255)
    this.U.uHorizonGlow.value.set(p.horizonGlow[0] / 255, p.horizonGlow[1] / 255, p.horizonGlow[2] / 255)
    this.U.uGlowStrength.value = p.glowStrength
    this.U.uHillColor.value.set(p.hillColor[0] / 255, p.hillColor[1] / 255, p.hillColor[2] / 255)
    this.U.uCelestialTint.value.set(
      p.celestialGlow[0] / 255,
      p.celestialGlow[1] / 255,
      p.celestialGlow[2] / 255,
    )
    this.U.uExposure.value = lift
    this.U.uWheatShadow.value.set(p.wheatShadow[0] / 255, p.wheatShadow[1] / 255, p.wheatShadow[2] / 255)
    this.U.uWheatBase.value.set(p.wheatBase[0] / 255, p.wheatBase[1] / 255, p.wheatBase[2] / 255)
    this.U.uWheatCrest.value.set(p.wheatCrest[0] / 255, p.wheatCrest[1] / 255, p.wheatCrest[2] / 255)
    this.U.uWheatLight.value.set(p.wheatLight[0] / 255, p.wheatLight[1] / 255, p.wheatLight[2] / 255)
    this.U.uSparsity.value = p.sparsity
    this.U.uWindMul.value = p.windMul
    this.U.uAmpMul.value = p.ampMul
    this.U.uStiff.value = p.stiffness

    const scan = p.lightBoost > 0.45 ? 0.97 : p.lightBoost > 0 ? 0.95 : 0.86
    this.ascii.uniforms.uScan.value = scan

    // 暗角跟着时刻走：星夜把四角压暗、范围也更宽，白天只留一点呼吸感，
    // 黄昏 / 黎明用同一个 dayT 连续过渡，不会硬切
    const nightT = 1 - p.dayT
    this.U.uVignette.value.set(lerp(0.07, 0.3, nightT), lerp(2.0, 1.5, nightT), lerp(2.2, 3.0, nightT))

    this.syncThemeVars()
  }

  /**
   * 面板背景跟当前主题色走：取天空上 / 中 / 地平线三处的颜色压到深底上，
   * 拼成一条竖向渐变（顶部天色 → 底部地平线光），季节与光位都体现在里面。
   * 混色比例压得比较低，奶油色文字在任何天色下都还够对比。
   */
  syncThemeVars() {
    const p = this.palette
    const top = panelShade(p.skyTop, 0.4)
    const mid = panelShade(p.skyMid, 0.34)
    const bot = panelShade(p.horizonGlow, 0.3)
    const key = `${top}|${mid}|${bot}`
    if (key === this._themeKey) return
    this._themeKey = key
    const root = document.documentElement.style
    root.setProperty('--panel-top', top)
    root.setProperty('--panel-mid', mid)
    root.setProperty('--panel-bot', bot)
    // 下拉列表 / 开关圆点这类必须不透明的背景，取同色系的实色
    root.setProperty('--panel-solid', panelShade(p.horizonGlow, 0.34, 1))
  }

  /* ---------------- 天体打光 ---------------- */

  // 天体越高越亮（日出 / 日落压暗、中天最亮），并且在天体周围铺一圈柔光。
  // 光影是连续的：每帧按当前时刻算一次目标调色板，再缓动过去。
  updateLighting(dt: number) {
    const d = Math.max(dt, 0)

    // 目标时刻：自动跟真实时间走，手动跟滑块，固定挡位用该挡位代表时刻
    if (!this.paused || this.lightMode === 'manual') {
      this._targetHour =
        this.lightMode === 'auto'
          ? clockHour()
          : this.lightMode === 'manual'
            ? this.manualHour
            : LIGHT_HOURS[this.lightMode]
    }

    // 时刻自己缓动：切挡位时天色与天体一起滑过去，而不是一帧跳到位。
    // 走最短路径（跳过去 20 多小时会直接把天色拉过头）
    let delta = this._targetHour - this.hour
    delta = (((delta + 12) % 24) + 24) % 24 - 12
    // 手动拖滑块要跟手（τ ≈ 0.12s），切挡位 / 跨昼夜时慢一点（τ ≈ 0.55s）
    const rate = this.lightMode === 'manual' ? 8 : 1.8
    if (Math.abs(delta) < 1e-4) this.hour = ((this._targetHour % 24) + 24) % 24
    else this.hour = (((this.hour + delta * (1 - Math.exp(-d * rate))) % 24) + 24) % 24

    // 调色板直接由时刻算出；只有时刻变了或季节在淡入时才重算
    let dirty = false
    if (this.hour !== this._paletteHour || this._seasonT < 1) {
      this._paletteHour = this.hour
      const lit = lightAt(this.hour)
      if (this._seasonT < 1) {
        this._seasonT = Math.min(1, this._seasonT + d / 1.2)
        this.palette = interpolatePalette(
          cloneSeasonLight(this._prevSeason, lit),
          cloneSeasonLight(this.seasonKey, lit),
          this._seasonT,
        )
      } else {
        this.palette = cloneSeasonLight(this.seasonKey, lit)
      }
      dirty = true
    }

    const arc = celestialArc(this.celestial, this.palette.isDay, this.hour)
    const day = this.palette.isDay
    const peak = day ? 1.12 : 1.07
    const base = day ? 0.85 : 0.94
    const targetExposure = base + (peak - base) * arc.height
    const targetGlow = arc.isSun ? 1.1 : 0.9
    const k = 1 - Math.exp(-d * 1.8)
    this.exposure += (targetExposure - this.exposure) * k
    this.glowAmt += (targetGlow - this.glowAmt) * k
    this.U.uCelestial.value.set(arc.x, arc.y, this.glowAmt)

    // 空闲帧（时刻停了、季节也淡完了、曝光也稳了）不再重推 uniform
    if (dirty || Math.abs(this.exposure - this._pushedExposure) > 0.0015) {
      this.applyPaletteUniforms()
      this._pushedExposure = this.exposure
    }
  }

  /* ---------------- 交互 ---------------- */

  setWindSpeed(v: number) {
    this.windSpeed = v
  }

  setWaveAmp(v: number) {
    this.waveAmp = v
  }

  setDensity(fontSize: number) {
    if (fontSize === this.fontSize) return
    this.fontSize = fontSize
    this.resize()
  }

  /** 镜头畸变：0 = 不变；>0 凸（桶形），<0 凹（枕形），四角往中间收 / 往两边撑 */
  setLens(v: number) {
    this.ascii.uniforms.uLens.value = Math.max(-0.6, Math.min(0.6, v))
  }

  setPaused(paused: boolean) {
    this.paused = paused
    if (!paused) this.lastTs = 0
  }

  setShowTurbine(on: boolean) {
    this.showTurbine = !!on
  }

  setCelestial(mode: CelestialMode) {
    this.celestial = mode || 'auto'
  }

  pointerMove(nx: number, ny: number) {
    if (this.pointer.x >= 0) {
      this.pointer.vx = nx - this.pointer.x
      const speed = Math.hypot(this.pointer.vx, ny - this.pointer.y)
      if (speed > 0.004 && Math.random() < 0.6) {
        this.entities.spawnDisturbed(nx, ny, 2, this.windSpeed)
      }
    }
    this.pointer.x = nx
    this.pointer.y = ny
    this.pointer.active = true
  }

  pointerLeave() {
    this.pointer.active = false
  }

  pointerDown(nx: number, ny: number) {
    this.pointer.x = nx
    this.pointer.y = ny
    this.pointer.active = true
    this.entities.addRipple(nx, ny, 1.3)
    this.entities.spawnDisturbed(nx, ny, 8, this.windSpeed)
  }

  bindEvents() {
    const onMove = (e: PointerEvent) =>
      this.pointerMove(e.clientX / window.innerWidth, e.clientY / window.innerHeight)
    const onDown = (e: PointerEvent) =>
      this.pointerDown(e.clientX / window.innerWidth, e.clientY / window.innerHeight)
    const onLeave = () => this.pointerLeave()
    const onResize = () => this.resize()
    this.canvas.addEventListener('pointermove', onMove)
    this.canvas.addEventListener('pointerdown', onDown)
    this.canvas.addEventListener('pointerleave', onLeave)
    window.addEventListener('resize', onResize)
    // 页面可见性由宿主（App.vue，useDocumentVisibility）统一控制起停
    this._cleanup = () => {
      this.canvas.removeEventListener('pointermove', onMove)
      this.canvas.removeEventListener('pointerdown', onDown)
      this.canvas.removeEventListener('pointerleave', onLeave)
      window.removeEventListener('resize', onResize)
    }
  }

  /* ---------------- 帧循环 ---------------- */

  start() {
    if (this.rafId) return
    this.lastTs = 0
    const loop = (ts: number) => {
      this.rafId = requestAnimationFrame(loop)
      if (!this.lastTs) this.lastTs = ts
      const dt = Math.min((ts - this.lastTs) / 1000, 0.05)
      this.lastTs = ts
      this.tick(dt)
    }
    this.rafId = requestAnimationFrame(loop)
  }

  stop() {
    if (this.rafId) cancelAnimationFrame(this.rafId)
    this.rafId = 0
  }

  dispose() {
    this.stop()
    this._cleanup()
    this.renderer.dispose()
  }

  tick(dt: number) {
    if (!this.paused) this.time += dt
    const step = this.paused ? 0 : dt

    // 时刻 / 调色板 / 天体光影每帧推一次：光影是连续渐变的，随时刻一直走
    this.updateLighting(dt)

    this.pointer.vx *= 0.88
    const p = this.palette
    this.entities.update(step, {
      time: this.time,
      windSpeed: this.windSpeed,
      palette: p,
      season: this.season,
    })

    this.U.uTime.value = this.time
    this.U.uWindSpeed.value = this.windSpeed
    this.U.uWaveAmp.value = this.waveAmp

    const ptr = this.U.uPointer.value
    if (this.pointer.active && this.pointer.x >= 0) {
      ptr.set(this.pointer.x, this.pointer.y, this.pointer.vx, 1)
    } else {
      ptr.set(-1, -1, 0, 0)
    }

    const ripples = this.entities.ripples
    const count = Math.min(ripples.length, 8)
    for (let i = 0; i < count; i++) {
      const rp = ripples[i]
      this.U.uRipples.value[i].set(rp.x, rp.y, rp.radius, rp.life * rp.strength * 1.45)
    }
    this.U.uRippleCount.value = count

    this.render()
    this.frame++
  }

  render() {
    const ctx: RenderCtx = {
      grid: this.grid,
      palette: this.palette,
      season: this.season,
      stops: this.stops,
      atlasIndex: this.glyphIndex,
      time: this.time,
      windSpeed: this.windSpeed,
      celestial: this.celestial,
      hour: this.hour,
      cellW: this.cellW,
      cellH: this.cellH,
      w: this.cssW,
      h: this.cssH,
      strokeBase: this.atlas.strokeBase,
    }

    this.backList.length = 0
    this.entities.collectCelestial(ctx, this.backList)
    if (this.showTurbine) this.entities.collectTurbine(ctx, this.backList)
    this.frontList.length = 0
    this.entities.collectFront(ctx, this.frontList)

    this.turbine.upload(this.backList)
    this.sprites.upload(this.frontList)

    const r = this.renderer
    r.setRenderTarget(this.cellRT)
    r.setClearColor(0x000000, 1)
    r.clear(true, false, false)
    r.render(this.sky.scene, this.sky.camera)
    r.render(this.turbine.scene, this.turbine.camera)
    r.render(this.field.scene, this.field.camera)
    r.render(this.sprites.scene, this.sprites.camera)

    r.setRenderTarget(null)
    r.render(this.ascii.scene, this.ascii.camera)
  }
}

// 面板的深底色：主题色按 k 混进来（k 越大越像天色），a 是不透明度
const PANEL_BASE: RGB = [14, 12, 10]

function panelShade(color: RGB, k: number, a = 0.9): string {
  const [r, g, b] = mixColor(PANEL_BASE, color, k)
  return `rgba(${r}, ${g}, ${b}, ${a})`
}

function isSeasonKey(key: string): key is SeasonKey {
  return (SEASON_KEYS as string[]).includes(key)
}
