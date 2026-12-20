// 渲染引擎：一张 cols×rows 的 cell RT + 一次全屏合成。
// 整场与屏幕分辨率解耦：4K 也只是多几次实例化，不会多出几万次文本绘制。

import * as THREE from 'three'
import { buildAtlas, BINS, CLOUD_CHARS, HILL_TOP_CHARS } from './atlas'
import type { Atlas } from './atlas'
import { makeSky } from './sky'
import type { SkyPass } from './sky'
import { makeField } from './field'
import type { FieldPass } from './field'
import { makeSprites } from './sprites'
import type { SpriteLayer } from './sprites'
import { makeAsciiPass } from './ascii'
import type { AsciiPass } from './ascii'
import { makeBackground, BG_SCALE, BG_EVERY } from './background'
import type { BackgroundPass } from './background'
import { makeCrtPass } from './crt'
import type { CrtPass, CrtTuning } from './crt'
import { autoDpr } from './budget'
import { createEntities, celestialArc } from './entities'
import { MAX_RIPPLES } from './glsl'
import type { Entities } from './entities'
import {
  SEASONS,
  SEASON_KEYS,
  LIGHT_NOMINAL,
  cloneSeasonLight,
  interpolatePalette,
  gradientStops,
  stopPositions,
  lightAt,
  lightFrames,
  mixColor,
  lerp,
  clamp,
  smoothstep01,
} from '../state/palette'
import type { LightFrame, LightKey, Palette, RGB, Season, SeasonKey } from '../state/palette'
import { clockHour } from '../state/auto'
import { DEFAULT_PLACE, moonState, sunTimes } from '../state/solar'
import type { MoonState } from '../state/solar'
import type { Place, SunTimes } from '../state/solar'
import { GOLDEN_MINOR, HOUSE_X, TURBINE_X } from './framing'
import { TAU, chance, int, randomSeed, range, resolveSeed, stream } from './random'
import type { Rng } from './random'
import type { CelestialMode, LightSetting } from '../state/config'
import { MAX_GLOW_SOURCES } from './types'
import type { GlowField, GlyphIndex, Grid, HitBox, RenderCtx, SmokePlume } from './types'

declare global {
  interface Window {
    __anemoi?: AnemoiEngine
  }
}

const FONT_STACK = '"JetBrains Mono", "Fira Code", "SF Mono", "Cascadia Code", Consolas, monospace'

// 云的漂移速度（单位：屏宽 / 秒）。云是大而慢的东西：默认风力下约四分半横穿一屏，
// 风力拉满也还有两分多钟。无风时也留一丝极慢的向右漂移，画面不至于彻底死掉。
const CLOUD_CALM_DRIFT = 0.0012
const CLOUD_WIND_DRIFT = 0.0035

/** 天体关掉后天体光影的保留比例：曝光向中性收敛、柔光只剩三成 */
const CELESTIAL_OFF_DIM = 0.3

/** 云线相对地平线的高度比：默认构图下云线是 0.355、地平线是 0.382 */
const CLOUD_RIM_RATIO = 0.355 / GOLDEN_MINOR
const CLOUD_RIM_AT_DEFAULT = GOLDEN_MINOR * CLOUD_RIM_RATIO

/** 地平线可调范围：上下各留一点，免得天空 / 田地彻底消失 */
const MIN_HORIZON = 0.18
const MAX_HORIZON = 0.78

/**
 * 省电：连续多久没人碰过画面（秒）之后降到 IDLE_FPS。
 * 壁纸绝大多数时间没人交互，30fps 与 5fps 在「云在漂、草在动」这个速度上很难分辨。
 * 没有开关：常驻壁纸永远该待在这一档，控制台可用 `__anemoi.idleAfter = 10` 缩短来复现。
 */
const IDLE_AFTER_S = 300
const IDLE_FPS = 5

/**
 * 帧间隔超过这个秒数就当作「中间被挂起过」（切后台、系统睡眠、被别的窗口遮住很久）。
 * 挂起期间的时间不应该补播：回来时时刻 / 换季 / 曝光直接跳到当前状态，
 * 否则自动光影会把过去一天的天色在几秒里快进一遍（调色板 + 背景 + 烟每帧重算）。
 * 用墙上时间（Date.now）判断：睡眠期间 performance.now() 不一定会走。
 */
const LONG_GAP_S = 30
/** 长间隔恢复后的一小段时间窗：期间迟到的换季回调也直接换，不播淡入 */
const SNAP_WINDOW_MS = 2000

/** 调色板重算的最小间隔（小时）：真实时间 1 分钟 = 1/60 h。见 updateLighting() */
const PALETTE_STEP = 1 / 60

/** 帧率低于这个值时不再跟垂直同步空转（rAF 每秒会醒 60~144 次，只为立刻 return） */
const TIMER_FPS = 15

/**
 * 自动风：目标风力 / 风向每隔 WIND_AUTO_MIN~WIND_AUTO_MAX 秒重掷一次，
 * 风本身用 WIND_AUTO_TAU 这个时间常数缓过去（换向 = 先慢慢停再转过去，不会一步跳变）。
 * 幅度只取滑块上限（±2.8）的三成左右：这是壁纸，不是天气预报。
 */
const WIND_AUTO_TAU = 4.5
const WIND_AUTO_MIN = 12
const WIND_AUTO_MAX = 28
const WIND_AUTO_PEAK = 0.8

/** 云在给定风速下的漂移速率。开方把大风段压扁：风从 0.5 拉到 2.8 只快一倍多，不会快到失真 */
function cloudDriftRate(w: number): number {
  const dir = w < 0 ? -1 : 1
  return dir * (CLOUD_CALM_DRIFT + CLOUD_WIND_DRIFT * Math.sqrt(Math.abs(w)))
}

/** 自动风的一次抽签：七成小风（方向各半），三成几乎静风。整体比滑杆柔软得多 */
function rollWindTarget(rng: Rng): number {
  if (chance(rng, 0.3)) return range(rng, -0.08, 0.08)
  return (chance(rng, 0.5) ? -1 : 1) * range(rng, 0.2, WIND_AUTO_PEAK)
}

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
    uWindDisp: { value: 0 },
    uWindStiffDisp: { value: 0 },
    uGrid: { value: new THREE.Vector2(1, 1) },
    // 屏幕物理宽高比：云 / 天体柔光 / 涟漪都靠它把自己换算成圆（竖屏不再压扁）
    uAspect: { value: 16 / 9 },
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
    uRipples: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4(0, 0, 0, 0)) },
    // 每个环的形态：x: 带宽, y: 纵向压缩, z: 角向频率, w: 角向相位
    uRippleShape: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4(0.09, 0.72, 3.2, 0)) },
    // 角向扰动强度：每屏的「涟漪性格」之一，由 setSeed 写
    uRippleAngle: { value: 0.22 },
    uRippleCount: { value: 0 },
    uStops: { value: Array.from({ length: 8 }, () => new THREE.Vector3()) },
    // 八个色标的纵向位置：随地平线缩放（见 palette.stopPositions）
    uStopY: { value: [...stopPositions(GOLDEN_MINOR)] },
    uHorizonGlow: { value: new THREE.Vector3(1, 1, 1) },
    uGlowStrength: { value: 0 },
    uGlowY: { value: GOLDEN_MINOR },
    // 天体：xy 归一化位置，z 柔光强度；再带一个光色与一个整体曝光
    uCelestial: { value: new THREE.Vector3(0.5, 0.2, 0) },
    uCelestialTint: { value: new THREE.Vector3(1, 0.94, 0.8) },
    uExposure: { value: 1 },
    uCloudColor: { value: new THREE.Vector3(1, 1, 1) },
    // 云 / 远山 / 麦田的种子：由 setSeed() 写，换一屏才变（resize 不会重洗）
    uCloudSeed: { value: new THREE.Vector3(17, 41, 0.5) },
    // 云漂了多远（屏宽，带符号）。CPU 侧积分后写入，不跟着 uTime 现算
    uCloudDrift: { value: 0 },
    // 云的可见上限（屏幕归一化）：跟着地平线走，云才会跟天空一起伸缩
    uCloudRim: { value: CLOUD_RIM_AT_DEFAULT },
    uHillSeed: { value: new THREE.Vector4(7.2, 0.6, 15, -1.2) },
    uHillAmp: { value: 1.3 },
    uHillBase: { value: 1.54 },
    uFieldSeed: { value: new THREE.Vector3(3, 5, 0.5) },
    uHillColor: { value: new THREE.Vector3(0.2, 0.2, 0.2) },
    uWheatShadow: { value: new THREE.Vector3(0.2, 0.1, 0.05) },
    uWheatBase: { value: new THREE.Vector3(0.8, 0.5, 0.2) },
    uWheatCrest: { value: new THREE.Vector3(1, 0.9, 0.5) },
    uWheatLight: { value: new THREE.Vector3(1, 0.95, 0.8) },
    // 涟漪是否要「反相」成阴影环（冬雪亮底上唯一能读出对比度的方向）
    uRippleShade: { value: 0 },
    uCloudG: { value: [0, 0, 0, 0, 0, 0] },
    uHillTopA: { value: 0 },
    uHillTopB: { value: 0 },
    uHillBody: { value: 0 },
    uHeads: { value: new Float32Array(6) },
    uHeadCount: { value: 5 },
    uStalks: { value: new Float32Array(4) },
    uStalkCount: { value: 4 },
    uStrokeBase: { value: atlas.strokeBase },
    // 笔画档数与档宽：麦田片元着色器按 bend 取档，必须与图集的 BINS 一致
    uBins: { value: BINS },
    uBinStep: { value: Math.PI / BINS },
    // 暗角：x = 强度，y = 衰减指数，z = 范围。随时刻连续变化
    uVignette: { value: new THREE.Vector3(0.14, 1.6, 2.4) },
  }
}

type EngineUniforms = ReturnType<typeof makeUniforms>

export class AnemoiEngine {
  readonly canvas: HTMLCanvasElement
  // 以下 GPU 侧资源由 initGpu() 建：WebGL 上下文丢失后会整套重建，所以不能是 readonly
  renderer!: THREE.WebGLRenderer
  atlas!: Atlas
  U!: EngineUniforms

  sky!: SkyPass
  turbine!: SpriteLayer
  field!: FieldPass
  sprites!: SpriteLayer
  ascii!: AsciiPass
  bg!: BackgroundPass
  crt!: CrtPass
  cellRT!: THREE.WebGLRenderTarget
  /** 天色 + 云 + 天体柔光：低分辨率 RT，按 BG_EVERY 分频重画（见 background.ts） */
  bgRT!: THREE.WebGLRenderTarget

  entities: Entities
  /** 烟囱的烟柱：几何由 entities 每帧写，颜色 / 透明度也在里面定；合成层按像素画 */
  /** 点击热区（归一化），分别由 collectHouse / collectTurbine 每帧写入 */
  chimney: HitBox = { x: 0, y: 0, w: 0, h: 0 }
  turbineHit: HitBox = { x: 0, y: 0, w: 0, h: 0 }
  houseHit: HitBox = { x: 0, y: 0, w: 0, h: 0 }
  /** 木屋的灯源：由 collectHouse 每帧写入，合成层按像素出光晕 */
  glow: GlowField = {
    sources: Array.from({ length: MAX_GLOW_SOURCES }, () => ({ x: 0, y: 0, r: 1 })),
    count: 0,
    amount: 0,
    color: [255, 230, 190],
  }
  smoke: SmokePlume = {
    x: 0.5,
    y: 0.5,
    len: 0,
    drift: 0,
    width: 0.01,
    density: 0,
    bend: 2,
    turb: 0,
    color: [200, 200, 200],
  }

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
  turbineX: number // 风机横向位置：0 = 最左，1 = 最右（默认偏右 0.8）
  showHouse: boolean
  houseX: number // 木屋横向位置：0 = 最左，1 = 最右（默认偏左 0.17）
  showSmoke: boolean
  turbineSpin: boolean
  houseLights: boolean
  /** 点烟囱时回调（App 用它翻转 settings.showSmoke，设置本身放在 Vue 侧持久化） */
  onChimneyClick: (() => void) | null = null
  /** 点风车时回调（同上，翻转 settings.turbineSpin） */
  onTurbineClick: (() => void) | null = null
  /** 点房子时回调（同上，翻转 settings.houseLights） */
  onHouseClick: (() => void) | null = null
  horizon: number // 地平线纵向位置：0 = 贴顶，1 = 贴底（默认是黄金分割线）
  hour: number // 实际渲染用的时刻：切挡位时会自己滑过去
  time: number
  dpr: number
  frame: number
  grid: Grid
  glyphIndex!: GlyphIndex
  /** 绘制缓冲的 DPR 目标：0 = 自动（跟随屏幕 DPR，封顶 2）；其余是绝对值，
   *  > 屏幕 DPR = 超采样（字更锐）、< 屏幕 DPR = 主动降采样（省 GPU） */
  maxDpr: number
  /** 帧率上限：0 = 跟随刷新率 */
  fpsCap: number
  /** 无人交互多久后进入省电档（秒）。控制台可改：`__anemoi.idleAfter = 10` */
  idleAfter: number
  /** 时间倍率：控制台用（`?speed=` 或 `__anemoi.setSpeed()`），默认 1 */
  speed: number

  palette: Palette
  stops: RGB[]
  /** 八个色标的纵向位置：随地平线缩放 */
  stopY: number[]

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
  /** 这一屏的种子：决定云型、远山、草簇纹路、星座、鸟的编队…… */
  seed: number
  // 帧率上限：刷新率由 rAF 自己探出来（探针只数 rAF，不受上限影响），
  // 上限再吸附到刷新率的整数分之一，避免 144Hz 上 60 档跑出 3:2 抖动
  private _refresh: number
  private _frameInterval: number
  private _probeStart: number
  private _probeFrames: number
  private _lastRender: number
  private _timer: number
  private _hudScale: number
  /** 正在 rAF / 定时器回调里执行（见 frameStep） */
  private _inFrame: boolean
  /** 这一帧的背景层（云 / 天色）要不要重画 */
  private _bgDirty: boolean
  private _bgCount: number
  /** 省电档：已经降过频了（下一次指针事件会退出） */
  private _idle: boolean
  /** 最后一次指针交互的时间戳（performance.now()，与 rAF / 定时器的时基一致） */
  private _lastInput: number
  /** 上一帧 / 上次停止运行时的墙上时间（Date.now）：长间隔检测用，见 noteResume() */
  private _lastActiveWall: number
  /** 这一帧要直接跳到当前状态（长间隔后恢复），不播光影缓动 / 换季淡入 */
  private _resync: boolean
  /** 长间隔恢复后的时间窗截止（Date.now）：期间迟到的换季也直接换 */
  private _snapUntil: number
  private _atlasKey!: string
  private _cleanup: () => void
  // 低频随机事件：流星 / 鸟群
  private _evRng: Rng
  private _eventTimer: number
  // 自动风：开关 + 滑块那个「基准值」+ 当前目标 + 下一次重掷的倒计时（见 updateWind）
  private _windAuto: boolean
  private _windBase: number
  private _windTarget: number
  private _windTimer: number
  // 云的漂移：累计位移 + 低通过后的风速（云的惯性大，风变了要几秒才跟上）
  private _cloudDrift: number
  private _cloudWind: number
  // 麦浪相位（∫ wind*windMul dt 与再乘 stiff 的一份）：不能拿 uTime*风速现算
  private _windDisp: number
  private _windStiffDisp: number
  // 烟柱噪声相位：同样按 dt 积分（速率随风），不能拿 time*风速现算——
  // 那样风速一变（自动风 / 拖滑杆）就会乘上已流逝的时间，噪声整块瞬移
  private _smokePhase: number
  // 草地稀疏度的种子扰动（秋季不该每屏都一样密）
  private _sparsityJitter: number
  // 光影：时刻自己缓动，调色板由时刻算出来；换季另有一套淡入
  private _targetHour: number
  // 日出 / 日落与当天的光位关键帧：一天只算一次（见 syncDay）；_clock 复用同一个 Date，免得每帧 new
  private _clock: Date
  private _dayStamp: number
  private _sun: SunTimes
  /** 当前月相与月亮地平位置：每帧按日期 + 渲染时刻 + 经纬度算 */
  private _moon: MoonState
  private _frames: LightFrame[]
  /** 位置（纬度 / 经度）：影响日出日落与正午落点 */
  private _place: Place
  private _paletteHour: number
  private _prevSeason: SeasonKey
  private _seasonT: number
  private _pushedExposure: number
  // 面板配色的去重 key：调色板每帧都会重算，色值没变就不碰 DOM
  private _themeKey: string
  // 上下文丢失期间不跑帧；恢复后按丢失前是否在跑来决定是否重启
  private _gpuLost: boolean
  private _wantRun: boolean
  /** 暂停帧的脏标记：为 false 表示画面自上次绘制以来没有任何变化，可以整帧跳过 */
  private _dirty: boolean

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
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
    this.turbineX = TURBINE_X
    this.showHouse = true
    this.houseX = HOUSE_X
    this.showSmoke = true
    this.turbineSpin = true
    this.houseLights = true
    this.horizon = GOLDEN_MINOR
    this.celestial = 'auto'
    this._clock = new Date()
    this._dayStamp = -1
    this._sun = { sunrise: 6, sunset: 18 }
    this._moon = { phase: 0, illum: 0, altitude: -90, azimuth: 0, above: false }
    this._place = { ...DEFAULT_PLACE }
    this._frames = lightFrames(this._sun)
    this.syncDay()
    this.hour = clockHour(this._clock)
    this._moon = moonState(this._clock, this.hour, this._place)
    this.time = 0
    this.dpr = 1
    this.frame = 0
    this.maxDpr = 2
    this.fpsCap = 30
    this.idleAfter = IDLE_AFTER_S
    this._idle = false
    this._lastInput = 0
    this._lastActiveWall = 0
    this._resync = false
    this._snapUntil = 0
    this._inFrame = false
    this._bgDirty = true
    this._bgCount = 0
    this.speed = 1
    this._refresh = 60
    this._frameInterval = 0
    this._probeStart = 0
    this._probeFrames = 0
    this._lastRender = 0
    this._timer = 0
    this._hudScale = 1
    this._gpuLost = false
    this._wantRun = false
    this._dirty = true
    this.grid = { cols: 1, rows: 1, horizonRow: 1 }

    this.palette = cloneSeasonLight(this.seasonKey, lightAt(this.hour, this._frames))
    this.stops = gradientStops(this.palette)
    this.stopY = stopPositions(GOLDEN_MINOR)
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

    this.seed = 0
    this._evRng = stream(0, 'events')
    this._eventTimer = 0
    this._windAuto = false
    this._windBase = 0.5
    this._windTarget = 0.5
    this._windTimer = 0
    this._cloudDrift = 0
    this._cloudWind = 0
    this._windDisp = 0
    this._windStiffDisp = 0
    this._smokePhase = 0
    this._sparsityJitter = 1

    this.initGpu()
    this.setSeed(resolveSeed())
    this.bindEvents()
  }

  /* ---------------- GPU 资源 ---------------- */

  /**
   * 建一整套 GPU 侧资源：renderer、字形图集、uniform 表、四趟场景、cell RT。
   * 上下文丢失（驱动 TDR、睡眠唤醒、驱动更新）后上下文里的纹理 / 程序全没了，
   * 只靠 three 自己的 restore 不会重新上传，所以这里整套重建。
   */
  private initGpu() {
    // 旧上下文已经失效，dispose 只是把 three 那边的引用和监听清掉
    if (this.cellRT) this.cellRT.dispose()
    if (this.bgRT) this.bgRT.dispose()
    if (this.crt) this.crt.dispose()
    if (this.atlas) this.atlas.texture.dispose()
    if (this.renderer) this.renderer.dispose()

    // 直绘合成（desynchronized）：少掉合成器那一次同步 / 拷贝，常驻场景省一点开销。
    // 这个属性只能在建上下文时决定，所以自己建好再交给 three；
    // 拿不到就退回 undefined，照旧让 three 自己建。
    const provided =
      this.canvas.getContext('webgl2', {
        antialias: false,
        alpha: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
        powerPreference: 'default',
        desynchronized: true,
      }) ?? undefined

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      context: provided,
      antialias: false,
      alpha: false,
      // 四趟场景全部 depthTest/depthWrite = false，靠绘制顺序分层：
      // 默认帧缓冲不需要深度 / 模版区，4K 下能省掉一张全屏分辨率、每像素 4 字节的附件
      depth: false,
      stencil: false,
      // 不强制独显：壁纸是常驻低负载场景，核显足够，笔记本上少一次独显唤醒
      powerPreference: 'default',
      preserveDrawingBuffer: false,
    })
    this.renderer.autoClear = false

    // 图集先按当前字号搭一份；resize() 会按实际格子尺寸再校准一次
    this._atlasKey = ''
    this.atlas = buildAtlas({ tileW: 9, tileH: 16, fontPx: Math.round(this.densityPx() * this.dpr) })
    const glyphIndex: GlyphIndex = {}
    for (const ch of this.atlas.chars) glyphIndex[ch] = this.atlas.glyphOf(ch)
    this.glyphIndex = glyphIndex

    this.U = makeUniforms(this.atlas)
    this.sky = makeSky(this.U)
    this.turbine = makeSprites(this.U)
    this.field = makeField(this.U, this.grid)
    this.sprites = makeSprites(this.U)
    this.ascii = makeAsciiPass(this.U, this.atlas)
    this.bg = makeBackground(this.U)
    this.crt = makeCrtPass(this.U)

    this.cellRT = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
    })
    this.ascii.setSource(this.cellRT.texture)

    // 背景层：低分辨率 + 双线性放大。半浮点保天色的渐变不出现色阶
    this.bgRT = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    })
    this.ascii.setBackground(this.bgRT.texture)
    this._bgDirty = true
    this._bgCount = 0

    this.applyGlyphs()
    this.applyPaletteUniforms()
    this.resize()
  }

  /** 上下文丢失：停帧，等浏览器把上下文还回来（必须由我们 preventDefault，否则不会恢复） */
  private handleContextLost(e: Event) {
    e.preventDefault()
    this._gpuLost = true
    this.cancelHandles()
  }

  /** 上下文恢复：整套重建，并把这一屏的种子重新写回去，画面接得上而不是换一屏 */
  private handleContextRestored() {
    if (!this._gpuLost) return
    this._gpuLost = false
    this._refresh = 60
    this._probeStart = 0
    this._probeFrames = 0
    this.initGpu()
    this.setSeed(this.seed || resolveSeed())
    if (this._wantRun) this.start()
  }

  /* ---------------- 种子 ---------------- */

  /**
   * 换一屏：重置云 / 远山 / 草簇的种子与全部实体。
   * resize 不经过这里，所以拖窗口不会把星星、鸟和山的形状重洗一遍。
   */
  setSeed(seed: number) {
    this.seed = seed >>> 0
    // 云型 / 山形都换了，背景层要整张重画
    this._bgDirty = true
    this._touch()

    // 天空：云型 + 云量阈值 + 远山的主频 / 相位 / 峰高
    const skyRng = stream(this.seed, 'sky')
    this.U.uCloudSeed.value.set(skyRng() * 64, skyRng() * 64, skyRng())
    // 十次里有一次是几乎躺平的矮山，其余是起伏正常的远山
    const hillAmp = chance(skyRng, 0.1) ? range(skyRng, 0.3, 0.5) : range(skyRng, 0.9, 1.6)
    this.U.uHillAmp.value = hillAmp
    // 基准高度跟着峰高缩放：矮山才会真的矮下去，而不是浮在地平线上方两行
    this.U.uHillBase.value = 0.5 + hillAmp * 0.8
    this.U.uHillSeed.value.set(
      range(skyRng, 5.5, 9.0),
      range(skyRng, 0, TAU),
      range(skyRng, 12, 19),
      range(skyRng, 0, TAU),
    )

    // 麦田：哈希域偏移 + 草簇相位 + 稀疏度 ±10%
    const fieldRng = stream(this.seed, 'field')
    this.U.uFieldSeed.value.set(fieldRng() * 64, fieldRng() * 64, fieldRng())
    this._sparsityJitter = range(fieldRng, 0.9, 1.1)
    this.U.uSparsity.value = this.palette.sparsity * this._sparsityJitter

    // 涟漪不是「点击一下 = 一个圆环」：一串波的形状由种子定下这一屏的性格
    const persona = this.entities.setSeed(this.seed)
    this.entities.init(this.grid)
    this.U.uRippleAngle.value = persona.angleGain

    // 低频随机事件：开场几秒后就来第一件，之后 25~85 秒一次
    this._evRng = stream(this.seed, 'events')
    this._eventTimer = range(this._evRng, 5, 14)
    // 换屏时云本来就换了一批，漂移从零起算（?seed= 复现的漂移也是干净的一条）
    this._cloudDrift = 0
    this._cloudWind = this.windSpeed
    this.U.uCloudDrift.value = 0
  }

  /** 换一屏（面板上的「重新洗牌」） */
  reshuffle() {
    this.setSeed(randomSeed())
    // 人在按按钮：从省电档里醒过来
    this._kick()
  }

  /* ---------------- 布局 ---------------- */

  resize() {
    const w = window.innerWidth
    const h = window.innerHeight
    // 屏幕原生 DPR（缩放 150% 就是 1.5）
    const native = window.devicePixelRatio || 1
    // maxDpr = 0 时是自动：跟随屏幕，封顶 2，再受设备像素预算约束（见 budget.ts）。
    // 4K / 5K / 超宽 + 高缩放屏上，按原生 DPR 开缓冲会到两三千万像素，
    // 合成层是逐像素跑的，那等于凭空多烧几倍 GPU；ASCII 的硬边风格不需要那么多像素
    const target = this.maxDpr > 0 ? this.maxDpr : autoDpr(w, h, native)
    this.dpr = Math.max(0.5, Math.min(3, target))
    this._touch()

    // HUD 缩放：面板尺寸全走 CSS 变量 --hud（见 styles/hud.css）。
    // WE 里 devicePixelRatio 恒为 1，4K 屏的 176px 面板只占屏幕宽度的 4.6%，
    // 太小看不清；按 1920×1080 为基准等比放大，最多 2 倍（浏览器 + 高 DPI 时本身就是 1）
    const hud = Math.max(1, Math.min(2, Math.min(w / 1920, h / 1080)))
    if (Math.abs(hud - this._hudScale) > 0.001) {
      this._hudScale = hud
      document.documentElement.style.setProperty('--hud', hud.toFixed(3))
    }
    this.renderer.setPixelRatio(this.dpr)
    this.renderer.setSize(w, h, false)
    this.canvas.style.width = w + 'px'
    this.canvas.style.height = h + 'px'
    // 降采样（精度 < 屏幕原生）时浏览器会双线性把画面拉大，笔画会发腮；
    // ASCII 要的是硬边，这一档改用像素复制；超采样时反过来必须留给浏览器做平滑下采样。
    // 只降不到一成（像素预算带来的 1.8 vs 2）不强制：1.1 倍的最近邻放大会把笔画
    // 捏得粗细不匀，这点差异交给浏览器双线性反而更干净。
    this.canvas.style.imageRendering = this.dpr < native * 0.9 ? 'pixelated' : 'auto'

    const { cellW: cssCellW, cellH: cssCellH } = measureCell(this.densityPx())
    const buf0 = this.renderer.getDrawingBufferSize(new THREE.Vector2())
    // 格子取整数设备像素：ASCII 合成层按整数格 texelFetch，字形才够锐
    const cellPxW = Math.max(5, Math.round(cssCellW * this.dpr))
    const cellPxH = Math.max(9, Math.round(cssCellH * this.dpr))
    const cols = Math.max(1, Math.ceil(buf0.x / cellPxW))
    const rows = Math.max(1, Math.ceil(buf0.y / cellPxH))
    // 地平线落在黄金分割线上：天空 38.2% / 田地 61.8%
    const horizonRow = Math.round(rows * clamp(this.horizon, MIN_HORIZON, MAX_HORIZON))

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
    // 物理宽高比用 CSS 尺寸算（与 DPR / 整数格宽无关）
    this.U.uAspect.value = w / Math.max(1, h)

    this.cellRT.setSize(cols, rows)
    // 背景层：绘制缓冲的 1/2 尺寸（片元数 1/4）。尺寸一改内容就作废，标脏重画
    const bgSize = new THREE.Vector2(
      Math.max(1, Math.round(buf0.x * BG_SCALE)),
      Math.max(1, Math.round(buf0.y * BG_SCALE)),
    )
    this.bgRT.setSize(bgSize.x, bgSize.y)
    this.bg.setSize(bgSize)
    this._bgDirty = true
    this.field.rebuild(this.grid)
    this.entities.init(this.grid)
    this.ensureAtlas(cellPxW, cellPxH)

    this.ascii.setSize(buf0, new THREE.Vector2(cellPxW, cellPxH), this.grid)
    this.crt.setSize(buf0, this.dpr)
  }

  /* ---------------- 调色板 ---------------- */

  ensureAtlas(tileW: number, tileH: number) {
    const key = `${tileW}x${tileH}@${this.dpr}#${this.densityPx().toFixed(2)}`
    if (key === this._atlasKey) return
    this._atlasKey = key
    const old = this.atlas
    this.atlas = buildAtlas({ tileW, tileH, fontPx: Math.round(this.densityPx() * this.dpr) })
    if (old) old.texture.dispose()
    this.ascii.setAtlas(this.atlas)
    this.applyGlyphs()
  }

  setSeason(key: string) {
    if (!isSeasonKey(key) || key === this.seasonKey) return
    // 换季要淡入 1.2s：暂停时循环是停的，这里必须把帧排上，否则会卡在半途
    this._kick()
    // 长间隔后回来（自动换季的回调迟到）：直接换掉，不播 1.2s 淡入
    const snap = this._resync || Date.now() < this._snapUntil
    // 从当下这张调色板淡入新季节，而不是直接换掉
    this._prevSeason = this.seasonKey
    this._seasonT = snap ? 1 : 0
    this.seasonKey = key
    this.season = SEASONS[key]
    if (snap) {
      this._resync = true
      this._paletteHour = -1e9
    }
    this.applyGlyphs()
  }

  /**
   * 当天的日出 / 日落与光位关键帧（冬至落日 16:49、夏至 19:11）：跨日才重算，
   * 每次只多一次 Date.now() + 一次日期比较。
   */
  private syncDay(): void {
    const now = this._clock
    now.setTime(Date.now())
    const stamp = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
    if (stamp === this._dayStamp) return
    this._dayStamp = stamp
    this._sun = sunTimes(now, this._place)
    this._frames = lightFrames(this._sun)
  }

  /** 位置：纬度改昼长、经度改正午落点（两者都会让关键帧整体挪动） */
  setPlace(lat: number, lon: number) {
    if (lat === this._place.lat && lon === this._place.lon) return
    this._place = { lat, lon }
    this._dayStamp = -1 // 让 syncDay() 下一帧重算日出日落
    this._kick()
  }

  /** 固定挡位落在今天的哪一刻（_frames 里没有时退回名义时刻，正常不会发生） */
  private frameHour(key: LightKey): number {
    return this._frames.find((f) => f.key === key)?.hour ?? LIGHT_NOMINAL[key]
  }

  /** 光影模式：auto 跟真实时间、manual 跟滑块、其余是固定挡位 */
  setLightMode(mode: LightSetting) {
    this.lightMode = mode
    // 时刻会自己滑向新目标（见 updateLighting），暂停时也要让它走完
    this._kick()
  }

  /** 手动模式下的时刻（0..24 小数） */
  setHour(hour: number) {
    this.manualHour = Math.min(24, Math.max(0, hour))
    this._kick()
  }

  /**
   * 光影是否已经到位（时刻收敛 + 换季淡入结束）。
   * 暂停时得靠它决定「还要不要再画」：时刻还在缓动的帧与上一帧不一样，
   * 不能当成静止画面跳过。
   */
  private lightingSettled(): boolean {
    if (this._seasonT < 1) return false
    let d = this._targetHour - this.hour
    d = (((d + 12) % 24) + 24) % 24 - 12
    return Math.abs(d) < 0.002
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
    // 调色板 / 曝光变化会改到画面，暂停时也要放行这一帧
    this._bgDirty = true
    this._touch()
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
    // 色标位置跟着地平线走：背景（天际线分层 + 天地交界那条窄过渡）才会一起移动
    const horizonFrac = this.horizonFrac()
    this.stopY = stopPositions(horizonFrac)
    this.stopY.forEach((y, i) => (this.U.uStopY.value[i] = y))
    // 云线同理：地平线抬高，整片云跟着往上收（默认构图下仍是 0.355，云型一比一不变）
    this.U.uCloudRim.value = horizonFrac * CLOUD_RIM_RATIO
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
    // 地面亮到接近纯白（冬雪）时，涟漪提亮是没有余量的：改成往阴影里压。
    // 阈值放在 0.6~0.9 之间：秋天的暗金底、春夏的绿底都不变，只有雪地会翻过来。
    const baseLum = (0.299 * p.wheatBase[0] + 0.587 * p.wheatBase[1] + 0.114 * p.wheatBase[2]) / 255
    this.U.uRippleShade.value = smoothstep01(clamp((baseLum - 0.6) / 0.3, 0, 1))
    this.U.uSparsity.value = p.sparsity * this._sparsityJitter
    this.U.uWindMul.value = p.windMul
    this.U.uAmpMul.value = p.ampMul
    this.U.uStiff.value = p.stiffness

    // 光照滤镜：暗部往天光偏、亮部往直射光偏。
    // 色温就直接取自当前调色板——太阳高度、季节、天气一变，滤镜自己跟着变。
    // 两个颜色先按亮度归一化（平均值 ≈ 1），乘上去只染色、不改整体明度。
    const shadowTint = colorTint(mixColor(p.skyMid, p.skyHorizon, 0.55))
    const lightTint = colorTint(mixColor(p.celestialGlow, p.wheatLight, 0.4))
    this.ascii.uniforms.uGradeShadow.value.setRGB(shadowTint[0], shadowTint[1], shadowTint[2])
    this.ascii.uniforms.uGradeLight.value.setRGB(lightTint[0], lightTint[1], lightTint[2])
    // 正午（lightBoost 接近 1）几乎不染色；黄昏 / 黎明 / 夜里最明显
    this.ascii.uniforms.uGradeAmt.value = 0.1 + 0.22 * (1 - clamp(Math.abs(p.lightBoost), 0, 1))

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
    // 这一帧是不是「挂起很久之后的第一帧」：消费掉标记，整段光影都直接对齐当前时刻
    const resync = this._resync
    this._resync = false
    // 每天重算一次日出 / 日落：所有关键帧都是按它们铺出来的
    this.syncDay()

    // 目标时刻：都在真实钟点上——自动跟真实时间，手动跟滑块，固定挡位取今天的那个关键帧。
    // 自动在暂停时不再推进（画面定格），手动 / 固定挡位随时都算：暂停时改挡位也得能看得到变化。
    if (this.lightMode === 'auto') {
      if (!this.paused) this._targetHour = clockHour(this._clock)
    } else if (this.lightMode === 'manual') {
      this._targetHour = this.manualHour
    } else {
      this._targetHour = this.frameHour(this.lightMode)
    }

    // 时刻自己缓动：切挡位时天色与天体一起滑过去，而不是一帧跳到位。
    // 走最短路径（跳过去 20 多小时会直接把天色拉过头）
    let delta = this._targetHour - this.hour
    delta = (((delta + 12) % 24) + 24) % 24 - 12
    // 手动拖滑块要跟手（τ ≈ 0.12s），切挡位 / 跨昼夜时慢一点（τ ≈ 0.55s）
    const rate = this.lightMode === 'manual' ? 8 : 1.8
    // 长间隔后恢复（切后台 / 睡眠一天）：直接跳到现在，不把这一天的天色变化快进一遍
    if (resync || Math.abs(delta) < 1e-4) this.hour = ((this._targetHour % 24) + 24) % 24
    else this.hour = (((this.hour + delta * (1 - Math.exp(-d * rate))) % 24) + 24) % 24

    // 恢复时顺带把换季淡入与低频事件也收干净：不要一回来就播一段换季 / 立刻放一群鸟
    if (resync) {
      this._seasonT = 1
      this._eventTimer = range(this._evRng, 25, 85)
    }

    // 调色板直接由时刻算出。
    // 注意：auto 模式下时刻每帧都在动一点点（真实时间 1 分钟才让它变 1/60 h），
    // 以前是「只要变了就重算整张调色板」——每帧几十次 mixColor 返回新数组，
    // 30fps 下就是每秒几千个小对象（GC 抖动，白白唤醒 CPU）。
    // 现在按 PALETTE_STEP 量化重算：1/60 hl 的色差肉眼看不出来，手动拖滑块则逐帧跟手。
    let dirty = false
    const step = this.lightMode === 'manual' ? 0 : PALETTE_STEP
    if (resync || Math.abs(this.hour - this._paletteHour) > step || this._seasonT < 1) {
      this._paletteHour = this.hour
      const lit = lightAt(this.hour, this._frames)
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

    // 月亮按真天文位置算：日期 + 渲染时刻 + 经纬度
    this._moon = moonState(this._clock, this.hour, this._place)
    const arc = celestialArc(
      this.celestial,
      this.palette.isDay,
      this.hour,
      this._sun,
      this._moon,
      this.horizonFrac(),
    )
    const day = this.palette.isDay
    const peak = day ? 1.12 : 1.07
    const base = day ? 0.85 : 0.94
    // 关掉天体后不打光就没主角：曝光拉回中性、柔光只留一小撮（否则天空会有一团没来由的亮斑）
    const dim = arc.visible ? 1 : CELESTIAL_OFF_DIM
    // 月亮光跟着被照亮比例和地平高度走：新月 / 月落之后不在地平上留一团亮斑
    const moonLight = arc.isSun || !arc.visible ? 1 : arc.glowK * (0.15 + 0.85 * arc.illum)
    const targetExposure = lerp(1, base + (peak - base) * arc.height * moonLight, dim)
    const targetGlow = (arc.isSun ? 1.1 : 0.9 * moonLight) * dim
    // 恢复时曝光 / 柔光也直接到位，不再补一段 2s 的亮度缓动
    const k = resync ? 1 : 1 - Math.exp(-d * 1.8)
    this.exposure += (targetExposure - this.exposure) * k
    this.glowAmt += (targetGlow - this.glowAmt) * k
    this.U.uCelestial.value.set(arc.x, arc.y, this.glowAmt)

    // 空闲帧（时刻停了、季节也淡完了、曝光也稳了）不再重推 uniform
    if (dirty || Math.abs(this.exposure - this._pushedExposure) > 0.0015) {
      this.applyPaletteUniforms()
      this._pushedExposure = this.exposure
    }
  }

  /* ---------------- 低频随机事件 ---------------- */

  /**
   * 每 25~85 秒掷一次：夜里可能是流星，其余时候可能是鸟群飞过。
   * 掷空（不投任何东西）就只是一段安静的时间。
   * 事件只在 fps 的 step 上走，暂停时不会凭空发作。
   */
  private updateEvents(step: number) {
    if (step <= 0) return

    this._eventTimer -= step
    if (this._eventTimer > 0) return
    this._eventTimer = range(this._evRng, 25, 85)

    const night = this.palette.starAlpha > 0.45
    const roll = this._evRng()
    if (night && roll < 0.4) this.entities.spawnMeteor()
    else if (roll < 0.78) this.entities.spawnFlock()
  }

  /* ---------------- 交互 ---------------- */

  setWindSpeed(v: number) {
    // 滑杆的值永远是「基准」：自动风开着时只记下它，关掉自动风后再生效
    this._windBase = v
    if (!this._windAuto) this.windSpeed = v
    this._kick()
  }

  /**
   * 自动风：风力与风向都随机，但幅度小、换向慢（见 updateWind）。
   * 开着时滑杆只当基准存着，关掉的那一刻就回到人定的那个值。
   */
  setWindAuto(on: boolean) {
    if (on === this._windAuto) return
    this._windAuto = on
    if (on) {
      // 从当下这股风里接手：只抽新目标，风自己慢慢荡过去
      this._windTarget = rollWindTarget(this._evRng)
      this._windTimer = range(this._evRng, WIND_AUTO_MIN, WIND_AUTO_MAX)
    } else {
      this.windSpeed = this._windBase
    }
    this._kick()
  }

  /**
   * 自动风：目标每 12~28 秒重掷一次，风用 τ≈4.5s 的指数缓动跟过去。
   * 只在有 step（没暂停）时走，暂停时风就冻在当下。
   */
  private updateWind(step: number) {
    if (!this._windAuto || step <= 0) return
    this._windTimer -= step
    if (this._windTimer <= 0) {
      this._windTimer = range(this._evRng, WIND_AUTO_MIN, WIND_AUTO_MAX)
      this._windTarget = rollWindTarget(this._evRng)
    }
    this.windSpeed += (this._windTarget - this.windSpeed) * (1 - Math.exp(-step / WIND_AUTO_TAU))
  }

  setWaveAmp(v: number) {
    this.waveAmp = v
    this._kick()
  }

  setDensity(fontSize: number) {
    if (fontSize === this.fontSize) return
    this.fontSize = fontSize
    this.resize()
    // 这是人在面板上拖滑杆：从省电档里醒过来
    this._kick()
  }

  /**
   * 实际拿去排版 / 光栅化的字号（CSS px）。
   * 4K 屏（WE 里 devicePixelRatio 恒为 1）的 CSS 像素只有 1080p 的一半大，
   * 同样的 14px 会排成 427 列、字符看着小一截；乘上 HUD 缩放系数后
   * 格子数与物理观感都和 1080p 那屏一致（14 → 28，约 226 列）。
   */
  private densityPx(): number {
    return this.fontSize * this._hudScale
  }

  /** 镜头畸变：0 = 不变；>0 凹（地平线弯成 ∪），<0 凸（弯成 ∩）；只弯竖直方向，不动竖边 */
  setLens(v: number) {
    this.ascii.uniforms.uLens.value = Math.max(-0.6, Math.min(0.6, v))
    this._kick()
  }

  /** CRT 滤镜总开关：默认关闭 */
  setCrt(on: boolean) {
    this.crt.setEnabled(!!on)
    this._kick()
  }

  /** CRT 详细参数：逐项写进 CRT uniform（由 settings.crtTune 持久化托管） */
  setCrtTuning(tuning: Partial<CrtTuning>) {
    this.crt.setTuning(tuning)
    this._kick()
  }

  /**
   * 帧率上限。0 = 跟随刷新率。
   * 非 0 时吸附到「刷新率 / 整数」：60Hz 上限 24 就跑 20fps（3 帧一次），
   * 而不是 2.5 帧一次那种忽快忽慢的节奏。
   */
  setFpsCap(cap: number) {
    this.fpsCap = Math.max(0, cap || 0)
    this._applyCap()
  }

  /**
   * 时间倍率（开发用）：整个时间轴按倍数推进——云漂、事件、换季淡入、光影缓动全一起快进，
   * 于是「跑上几个小时会怎样」几秒就能看到。取值范围限死在 0.05..64，
   * 再大就超出单帧步长的意义了（一帧跨过好几秒，低频事件会排成一队）。
   * 不改帧率上限：倍率只是让每一帧代表更多时间，不额外烧 GPU。
   */
  setSpeed(speed: number) {
    this.speed = Number.isFinite(speed) ? Math.min(64, Math.max(0.05, speed)) : 1
    this._kick()
  }

  /**
   * 绘制缓冲的 DPR 目标。0 = 自动（跟随屏幕 DPR，封顶 2）。
   * 非 0 是绝对值：在 100% 缩放的屏上选 1.5 / 2.0 就是超采样（字形明显更锐），
   * 在高缩放屏上选 1.0 就是主动降采样（填充率直接降四倍）。
   */
  setMaxDpr(max: number) {
    const next = max > 0 ? Math.max(0.5, Math.min(3, max)) : 0
    if (Math.abs(next - this.maxDpr) < 1e-3) return
    this.maxDpr = next
    this.resize()
    this._kick()
  }

  private applyFrameGate() {
    const cap = this.capNow()
    if (!cap || cap >= this._refresh - 1) {
      this._frameInterval = 0
      return
    }
    const divisor = Math.max(1, Math.ceil(this._refresh / cap))
    this._frameInterval = (1000 * divisor) / this._refresh
  }

  /** 当前真正生效的帧率上限：省电档会把设置里的上限再压一档 */
  private capNow(): number {
    if (!this._idle) return this.fpsCap
    return this.fpsCap > 0 ? Math.min(this.fpsCap, IDLE_FPS) : IDLE_FPS
  }

  /**
   * 帧率档位变了（设置 / 省电档切换）：重算限帧间隔，并换掉已经排上的回调。
   * 驱动方式可能一起变（rAF ⇄ 定时器），时间基准也必须重置，
   * 否则 rAF 的时间戳和定时器的时基混着算会得出一大段 dt。
   */
  private _applyCap() {
    this.applyFrameGate()
    this.cancelHandles()
    this.lastTs = 0
    this._lastRender = 0
    // 重新测刷新率：定时器模式下探针不跑，回到 rAF 时要重新对齐
    this._probeStart = 0
    this._probeFrames = 0
    this._dirty = true
    this.arm()
  }

  /** 距上一帧 / 上次停下的墙上时间间隔（毫秒）；还没跑过时返回 0 */
  private awayMs(): number {
    return this._lastActiveWall > 0 ? Math.max(0, Date.now() - this._lastActiveWall) : 0
  }

  /**
   * 中间被挂起过（切后台 / 睡眠 / 被遮住很久）：标一个「直接切到当前状态」，
   * 回来第一帧不补播挂起期间的时间。
   */
  private noteResume() {
    if (this.awayMs() <= LONG_GAP_S * 1000) return
    this._resync = true
    this._snapUntil = Date.now() + SNAP_WINDOW_MS
  }

  /** 把帧排上（暂停时循环是停的，连 rAF 都不排） */
  private _wake() {
    // 正在这一帧里：循环本来就会继续，别重置时间基准、也别再排一个回调
    if (this._inFrame) return
    if (!this._wantRun || this._gpuLost) return
    if (this.rafId || this._timer) return
    this.noteResume()
    this.lastTs = 0
    this._lastRender = 0
    this.arm()
  }

  /**
   * 内部慢变量改了画面（天色、种子、尺寸…）：只标脏 + 把帧排上。
   * 这类变化每帧 / 每分钟都可能自己发生，**不算「有人碰过」**，
   * 否则省电档永远等不到 5 分钟。
   */
  private _touch() {
    this._dirty = true
    this._wake()
  }

  /**
   * 有人动了（改设置、拖滑块、暂停切回来、点一下画面）：
   * 先退出省电档、重新计时，再标脏唤醒。
   */
  private _kick() {
    if (this._idle) {
      this._idle = false
      this._lastInput = performance.now()
      this._applyCap()
      return
    }
    this._touch()
  }

  /** 指针交互：退出省电档，重新计时 */
  private _markInput() {
    this._lastInput = performance.now()
    this._kick()
  }

  setPaused(paused: boolean) {
    this.paused = paused
    if (!paused) {
      this.lastTs = 0
      this._kick()
    }
  }

  setShowTurbine(on: boolean) {
    this.showTurbine = !!on
    this._kick()
  }

  /** 风机横向位置（0..1）：“要不要画”由 setShowTurbine 控制，这里只管摆在哪 */
  setTurbineX(x: number) {
    this.turbineX = Number.isFinite(x) ? clamp(x, 0, 1) : TURBINE_X
    this._kick()
  }

  setShowHouse(on: boolean) {
    this.showHouse = !!on
    this._kick()
  }

  /** 木屋的灯开不开：点房子就是切这个开关（关掉后夜里玻璃也是冷的） */
  setHouseLights(on: boolean) {
    this.houseLights = !!on
    this._kick()
  }

  /** 风车转不转：点风车就是切这个开关（停转时叶片冻在当下角度） */
  setTurbineSpin(on: boolean) {
    this.turbineSpin = !!on
    this._kick()
  }

  /** 烟囱冒不冒烟：点烟囱就是切这个开关 */
  setShowSmoke(on: boolean) {
    this.showSmoke = !!on
    this._kick()
  }

  /** 木屋横向位置（0..1）：“要不要画”由 setShowHouse 控制，这里只管摆在哪 */
  setHouseX(x: number) {
    this.houseX = Number.isFinite(x) ? clamp(x, 0, 1) : HOUSE_X
    this._kick()
  }

  /** 地平线在屏幕上的实际占比（按格子取整后的值；布局还没算出来时退回设置值） */
  private horizonFrac(): number {
    return this.grid.rows > 1 ? this.grid.horizonRow / this.grid.rows : this.horizon
  }

  /**
   * 地平线纵向位置（0..1，从上往下量）。只重算分界那一行 + 依赖它的几何，
   * 不整套 resize：拖滑杆时不必重测字体、重开渲染目标。
   */
  setHorizon(y: number) {
    const next = Number.isFinite(y) ? clamp(y, MIN_HORIZON, MAX_HORIZON) : GOLDEN_MINOR
    if (next === this.horizon) return
    this.horizon = next
    const { cols, rows, horizonRow } = this.grid
    const row = Math.round(rows * next)
    if (row === horizonRow) {
      this._kick()
      return
    }
    this.grid = { cols, rows, horizonRow: row }
    this.U.uHorizon.value = row
    this.U.uGlowY.value = (row + 0.5) / rows
    this.field.rebuild(this.grid)
    this.entities.init(this.grid)
    // 背景渐变的分层位置也要跟着重推（色标位置由地平线算）
    this.applyPaletteUniforms()
    // 拖滑杆是人：从省电档里醒过来
    this._kick()
  }

  setCelestial(mode: CelestialMode) {
    this.celestial = mode || 'auto'
    this._kick()
  }

  pointerMove(nx: number, ny: number) {
    this._markInput()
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
    this._kick()
    // 悬在烟囱上给个手型：不然没人知道这里能点
    this.canvas.style.cursor =
      this.hitChimney(nx, ny) || this.hitTurbine(nx, ny) || this.hitHouse(nx, ny) ? 'pointer' : ''
  }

  pointerLeave() {
    this.pointer.active = false
    this.canvas.style.cursor = ''
    this._kick()
  }

  /** 在某个热区里；热区本身已经带了几格的宽容边 */
  private inBox(box: HitBox, nx: number, ny: number): boolean {
    if (box.w <= 0 || box.h <= 0) return false
    return nx >= box.x && nx <= box.x + box.w && ny >= box.y && ny <= box.y + box.h
  }

  /** 点在烟囱上（高密度下烟囱只有几个像素，热区自带宽容边） */
  hitChimney(nx: number, ny: number): boolean {
    return this.showHouse && this.inBox(this.chimney, nx, ny)
  }

  /** 点在风车上（轮毂周围一圈） */
  hitTurbine(nx: number, ny: number): boolean {
    return this.showTurbine && this.inBox(this.turbineHit, nx, ny)
  }

  /** 点在房子上（窗 + 门那片墙：点它开关灯） */
  hitHouse(nx: number, ny: number): boolean {
    return this.showHouse && this.inBox(this.houseHit, nx, ny)
  }

  pointerDown(nx: number, ny: number) {
    this._markInput()
    this.pointer.x = nx
    this.pointer.y = ny
    this.pointer.active = true
    this._kick()
    // 点烟囱 / 风车只切开关，不溅涟漪：那一下是「操作」，不是「跟画面互动」
    if (this.hitChimney(nx, ny)) {
      this.onChimneyClick?.()
      return
    }
    if (this.hitTurbine(nx, ny)) {
      this.onTurbineClick?.()
      return
    }
    if (this.hitHouse(nx, ny)) {
      this.onHouseClick?.()
      return
    }
    // 涟漪只属于田里：点在天空（地平线以上）不溅波，那片天空的回应是流星（见下）。
    const skyBottom = this.grid.horizonRow / this.grid.rows
    if (ny >= skyBottom) {
      // 一次点击就是一串波：环数、速度、亮度、水纹形态都在这里随机（1.1 是基准强度）
      this.entities.addRipple(nx, ny, 1.1)
      // 溅起的草粒也随机：4~10 颗，不再是固定 8 颗
      this.entities.spawnDisturbed(nx, ny, int(Math.random, 4, 10), this.windSpeed)
    } else if (this.palette.starAlpha > 0.45) {
      // 点天空才掉一颗流星；白天星体层几乎不存在，划过去也看不见，所以只在夜里响应。
      // 鸟群只由低频随机事件投放，不再由点击触发。
      this.entities.spawnMeteor()
    }
  }

  bindEvents() {
    const onMove = (e: PointerEvent) =>
      this.pointerMove(e.clientX / window.innerWidth, e.clientY / window.innerHeight)
    const onDown = (e: PointerEvent) =>
      this.pointerDown(e.clientX / window.innerWidth, e.clientY / window.innerHeight)
    const onLeave = () => this.pointerLeave()
    const onResize = () => this.resize()
    const onContextLost = (e: Event) => this.handleContextLost(e)
    const onContextRestored = () => this.handleContextRestored()
    this.canvas.addEventListener('pointermove', onMove)
    this.canvas.addEventListener('pointerdown', onDown)
    this.canvas.addEventListener('pointerleave', onLeave)
    this.canvas.addEventListener('webglcontextlost', onContextLost)
    this.canvas.addEventListener('webglcontextrestored', onContextRestored)
    window.addEventListener('resize', onResize)
    // 页面可见性由宿主（App.vue，useDocumentVisibility）统一控制起停
    this._cleanup = () => {
      this.canvas.removeEventListener('pointermove', onMove)
      this.canvas.removeEventListener('pointerdown', onDown)
      this.canvas.removeEventListener('pointerleave', onLeave)
      this.canvas.removeEventListener('webglcontextlost', onContextLost)
      this.canvas.removeEventListener('webglcontextrestored', onContextRestored)
      window.removeEventListener('resize', onResize)
    }
  }

  /* ---------------- 帧循环 ---------------- */

  start() {
    this._wantRun = true
    // 恢复播放时先画一帧，即便当前是暂停状态（暂停期间可能整帧被跳过）
    this._dirty = true
    // 离开很久再回来：不补播挂起期间的光影 / 换季 / 事件，直接对齐当前状态
    this.noteResume()
    // 上下文丢失期间不能跑：renderer 已经不可用
    if (this._gpuLost) return
    // 刚回到前台：省电档重新计时（离开很久不等于「一直没人碰过」）
    this._lastInput = performance.now()
    this._idle = false
    this.cancelHandles()
    this._applyCap()
  }

  /**
   * 低帧率档（≤ TIMER_FPS）不再跟着垂直同步空转：改用定时器按需要的节奏唤醒，
   * 两次唤醒之间浏览器可以真正空闲（rAF 每秒钟会醒 60~144 次，只为立刻 return）。
   * 高帧率仍走 rAF，能对齐垂直同步，不会因为定时器漂移而抖动。
   */
  private timerMode(): boolean {
    const cap = this.capNow()
    return cap > 0 && cap <= TIMER_FPS
  }

  private cancelHandles() {
    if (this.rafId) cancelAnimationFrame(this.rafId)
    this.rafId = 0
    if (this._timer) clearTimeout(this._timer)
    this._timer = 0
  }

  /** 排下一帧：rAF 与定时器二选一 */
  private arm() {
    if (!this._wantRun || this._gpuLost) return
    // 已经排上了就不重复排：帧循环只应该有一个在飞的回调
    if (this.rafId || this._timer) return
    if (this.timerMode()) {
      // 定时器模式不再吸附到刷新率的整数分之一：直接按请求的帧率走
      this._timer = window.setTimeout(() => {
        this._timer = 0
        this.frameStep(performance.now())
      }, Math.max(16, 1000 / Math.max(1, this.capNow())))
      return
    }
    this.rafId = requestAnimationFrame((ts) => {
      this.rafId = 0
      this.frameStep(ts)
    })
  }

  /**
   * 帧循环的一次回调。
   * rAF / 定时器在被调用前就把句柄清掉了（rafId = 0 / _timer = 0），
   * 所以「现在正处在一帧里」这件事必须单独标记：否则这一帧里任何一次
   * _kick() 都会误以为循环停了，跟着重置时间基准（dt 恒为 0）、再排一个回调。
   */
  private frameStep(ts: number) {
    this._inFrame = true
    try {
      this.step(ts)
    } finally {
      this._inFrame = false
    }
  }

  private step(ts: number) {
    // 上下文丢了就不要再调用 render：tick 里所有 uniform 写入都是无意义的
    if (this._gpuLost) return

    // 省电档：长时间无人交互就降帧（只改帧率，不换驱动方式以外的任何东西）
    if (!this._idle && ts - this._lastInput > this.idleAfter * 1000) {
      this._idle = true
      // _applyCap 会重排回调（含 rAF ⇄ 定时器切换），所以这里直接返回
      this._applyCap()
      return
    }

    if (this.timerMode()) {
      this.renderFrame(ts)
    } else {
      // 刷新率探针：只数 rAF 回调，不受帧率上限影响；探到之后才把上限算成整数分之一
      if (this._probeFrames < 20) {
        if (!this._probeStart) {
          this._probeStart = ts
        } else if (ts > this._probeStart) {
          this._probeFrames++
          if (this._probeFrames >= 20) {
            const measured = (this._probeFrames * 1000) / (ts - this._probeStart)
            if (measured > 20 && measured < 400) {
              this._refresh = measured
              this.applyFrameGate()
            }
          }
        }
      }

      // 限帧：离上一帧还不够一个间隔就只排下一帧，不推进时间（dt 按真实时间算，速度不变）
      const gated = this._frameInterval > 0 && this._lastRender > 0 && ts - this._lastRender < this._frameInterval - 1
      if (!gated) this.renderFrame(ts)
    }

    // 暂停且画面没有任何变化：干脆连下一帧都不排。
    // 以前暂停只是“跳过 render”，rAF 仍每秒醒 60~144 次——那点 CPU 足够把
    // 核显 / CPU 从深睡里拽出来，常驻壁纸一天下来不是小数目。
    // 画面要动时，任何入口都会调 _kick() 重新起步。
    if (this.paused && !this._dirty && this.lightingSettled()) {
      this.cancelHandles()
      return
    }

    this.arm()
  }

  private renderFrame(ts: number) {
    // 不经过 stop/start 的挂起（Wallpaper Engine 遮挡停 rAF、系统睡眠）也在这里兜住
    this.noteResume()
    this._lastActiveWall = Date.now()
    this._lastRender = ts
    if (!this.lastTs) this.lastTs = ts
    // dt 的上限要跟着帧率放开：5fps 下一帧就隔了 0.2s，卡在 0.05 会让动画只跑四分之一速
    const cap = this.capNow()
    const maxDt = cap > 0 ? Math.max(0.05, 1.5 / cap) : 0.05
    const dt = Math.min((ts - this.lastTs) / 1000, maxDt)
    this.lastTs = ts
    this.tick(dt)
  }

  stop() {
    this._wantRun = false
    this.cancelHandles()
    this._lastRender = 0
    this._lastActiveWall = Date.now()
  }

  dispose() {
    this.stop()
    this._cleanup()
    this.renderer.dispose()
  }

  tick(dt: number) {
    // 开发用时间倍率：在 dt 上乘一次，后面所有累计量（this.time、云的漂移积分、事件计时）
    // 就自动跟着快进，不用每处单独改
    if (this.speed !== 1) dt *= this.speed
    if (!this.paused) this.time += dt
    const step = this.paused ? 0 : dt

    // 时刻 / 调色板 / 天体光影每帧推一次：光影是连续渐变的，随时刻一直走
    this.updateLighting(dt)

    // 暂停且画面没有任何变化（没动鼠标、没拖滑块、换季淡入也结束了、时刻也滑到位了）：
    // 这一帧与上一帧逐像素相同，连 render 都不必跑。所有会改变画面的入口都会置 _dirty
    if (this.paused && !this._dirty && this.lightingSettled()) return

    this.pointer.vx *= 0.88
    // 自动风：先推进风，再取这一帧的 wind（缓动出来的值直接喂给草、风机、云、烟）
    this.updateWind(step)
    const wind = this.windSpeed
    // 麦浪与阵风前沿的相位也按 dt 积分（含季节的 windMul / stiff）：
    // 风变向时只是相位前进速度变号 / 变慢，不会像 uTime*风速 那样整片瞬移
    const windScaled = wind * this.palette.windMul
    this._windDisp += step * windScaled
    this._windStiffDisp += step * windScaled * this.palette.stiffness
    this.U.uWindDisp.value = this._windDisp
    this.U.uWindStiffDisp.value = this._windStiffDisp
    // 烟：相位按当前风速积分（风越大翻得越快），换风只改速度不改位置
    this._smokePhase += step * (0.05 + 0.16 * Math.min(Math.abs(wind), 1.6))
    this.updateEvents(step)

    // 云另算：先低通（云的惯性大，风变了要几秒才跟上），再积分位移
    this._cloudWind += (wind - this._cloudWind) * (1 - Math.exp(-step / 4))
    this._cloudDrift += step * cloudDriftRate(this._cloudWind)
    this.U.uCloudDrift.value = this._cloudDrift
    const p = this.palette
    this.entities.update(step, {
      time: this.time,
      windSpeed: wind,
      palette: p,
      season: this.season,
      turbineSpin: this.turbineSpin,
    })

    this.U.uTime.value = this.time
    this.U.uWindSpeed.value = wind
    this.U.uWaveAmp.value = this.waveAmp

    const ptr = this.U.uPointer.value
    if (this.pointer.active && this.pointer.x >= 0) {
      ptr.set(this.pointer.x, this.pointer.y, this.pointer.vx, 1)
    } else {
      ptr.set(-1, -1, 0, 0)
    }

    const ripples = this.entities.ripples
    const count = Math.min(ripples.length, MAX_RIPPLES)
    const windPull = Math.min(1, Math.abs(wind) * 0.5)
    for (let i = 0; i < count; i++) {
      const rp = ripples[i]
      // 点亮曲线：出生即亮、中段最亮、末段收回。
      // 原来是随 life 线性变暗，环到最后会突然变薄消失。
      const progress = 1 - clamp(rp.life, 0, 1)
      const flick = Math.pow(Math.sin(Math.PI * progress), 0.6)
      this.U.uRipples.value[i].set(rp.x, rp.y, rp.radius, flick * rp.strength * 1.45)
      // 环被风抹得再扁一点：风越大，水纹沿视线方向越压
      this.U.uRippleShape.value[i].set(rp.band, rp.ecc * (1 - 0.08 * windPull), rp.angK, rp.phase)
    }
    this.U.uRippleCount.value = count

    this.render()
    this._dirty = false
    this.frame++
  }

  render() {
    const ctx: RenderCtx = {
      grid: this.grid,
      palette: this.palette,
      season: this.season,
      seasonKey: this.seasonKey,
      stops: this.stops,
      stopY: this.stopY,
      atlasIndex: this.glyphIndex,
      time: this.time,
      windSpeed: this.windSpeed,
      smokePhase: this._smokePhase,
      celestial: this.celestial,
      turbineX: this.turbineX,
      houseX: this.houseX,
      hour: this.hour,
      sun: this._sun,
      moon: this._moon,
      cellW: this.cellW,
      cellH: this.cellH,
      w: this.cssW,
      h: this.cssH,
      strokeBase: this.atlas.strokeBase,
      // 云 / 天体柔光：星点在 CPU 侧要估出「脚下这片天有多亮」（见 clouds.ts）
      cloud: {
        rim: this.U.uCloudRim.value as number,
        drift: this.U.uCloudDrift.value as number,
        seed: [this.U.uCloudSeed.value.x, this.U.uCloudSeed.value.y, this.U.uCloudSeed.value.z],
        aspect: this.U.uAspect.value as number,
      },
      celestialAmt: this.glowAmt,
      smoke: this.smoke,
      chimney: this.chimney,
      turbine: this.turbineHit,
      house: this.houseHit,
      showSmoke: this.showSmoke,
      houseLights: this.houseLights,
      glow: this.glow,
    }

    this.backList.length = 0
    this.entities.collectCelestial(ctx, this.backList)
    if (this.showTurbine) this.entities.collectTurbine(ctx, this.backList)
    this.frontList.length = 0
    this.entities.collectFront(ctx, this.frontList)
    // 木屋必须在所有图层前面（用户指定）：麦田、星鸟、天气都压不住它。
    // 同一层里后入列的画在上层，所以放在 collectFront 之后。
    this.smoke.density = 0
    // 木屋不画 / 关了烟时烟柱也一起收掉（烟囱没了，烟不能自己飘着）
    this.smoke.len = 0
    // 木屋不画时也没有灯，柔光要一起熄掉
    this.glow.count = 0
    this.glow.amount = 0
    if (this.showHouse) this.entities.collectHouse(ctx, this.frontList)
    this.applySmokeUniforms()

    this.turbine.upload(this.backList)
    this.sprites.upload(this.frontList)

    const r = this.renderer

    // 背景层（天色 + 天体柔光 + 云）：低分辨率 RT，按 BG_EVERY 分频重画。
    // 这是整帧里唯一逐像素求噪声的地方，放到 1/2 分辨率 + 1/3 帧率就是 12 倍的像素账。
    // 全屏 quad 自己铺满整张 RT，不靠 clear。
    if (this.bgDue()) {
      r.setRenderTarget(this.bgRT)
      r.render(this.bg.scene, this.bg.camera)
    }

    r.setRenderTarget(this.cellRT)
    r.setClearColor(0x000000, 1)
    r.clear(true, false, false)
    r.render(this.sky.scene, this.sky.camera)
    r.render(this.turbine.scene, this.turbine.camera)
    r.render(this.field.scene, this.field.camera)
    r.render(this.sprites.scene, this.sprites.camera)

    if (this.crt.enabled) {
      // CRT 开启：ASCII 先渲进 RT，再走 Bloom + CRT 后期
      this.crt.render(r, this.ascii.scene, this.ascii.camera)
    } else {
      r.setRenderTarget(null)
      r.render(this.ascii.scene, this.ascii.camera)
    }
  }

  /** 背景层这一帧要不要重画：标脏 / 暂停脏帧 / 每 BG_EVERY 帧一次 */
  private bgDue(): boolean {
    if (this._bgDirty || this.paused) {
      this._bgDirty = false
      this._bgCount = 0
      return true
    }
    this._bgCount = (this._bgCount + 1) % BG_EVERY
    return this._bgCount === 0
  }

  /** 把烟柱几何推给合成层。噪声域的相位跟着时间缓慢推进，烟才是往上翻的 */
  private applySmokeUniforms() {
    const u = this.ascii.uniforms
    const s = this.smoke
    u.uSmokeBase.value.set(s.x, s.y)
    u.uSmokeLen.value = s.len
    u.uSmokeDrift.value = s.drift
    u.uSmokeWidth.value = s.width
    u.uSmokeDensity.value = s.density
    u.uSmokeColor.value.setRGB(s.color[0] / 255, s.color[1] / 255, s.color[2] / 255)
    u.uSmokeBend.value = s.bend
    u.uSmokeTurb.value = s.turb
    // 相位已在 tick 里按 dt 积分好（见 _smokePhase），这里只推给着色器
    u.uSmokePhase.value = this._smokePhase

    // 木屋的灯：一层一盏推到合成层；灯关了就 amount = 0，整段在着色器里直接短路
    const g = this.glow
    u.uGlowCount.value = g.count
    u.uGlowAmt.value = g.amount
    u.uGlowColor.value.setRGB(g.color[0] / 255, g.color[1] / 255, g.color[2] / 255)
    for (let i = 0; i < g.count; i++) {
      const s2 = g.sources[i]
      u.uGlowSrc.value[i].set(s2.x, s2.y, s2.r)
    }
  }
}

/**
 * 把一个颜色变成「染色乘数」：除以它自己的亮度，于是乘上去平均仍是 1，
 * 只改色相与冷暖，不动整体明度（否则光照滤镜会顺手把画面提亮 / 压黑）。
 */
function colorTint(c: RGB): RGB {
  const lum = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255
  if (lum < 0.02) return [1, 1, 1]
  return [c[0] / 255 / lum, c[1] / 255 / lum, c[2] / 255 / lum]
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
