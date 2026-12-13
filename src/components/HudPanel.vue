<script setup lang="ts">
// 面板脚本：拖拽 + 节流 resize 自适应
import { computed, defineComponent, h, nextTick, onMounted, ref, watch } from 'vue'
import { useDraggable, useEventListener, useFullscreen, useThrottleFn } from '@vueuse/core'
import { settings, DEFAULT_SETTINGS, DPR_OPTIONS, FPS_OPTIONS } from '../state/config'
import type { Settings } from '../state/config'
import { autoDpr as autoDprFor } from '../render/budget'
import { SEASONS, LIGHTS, LIGHT_HOURS, SEASON_KEYS, LIGHT_KEYS } from '../state/palette'
import type { LightKey, SeasonKey } from '../state/palette'
import { formatClock } from '../state/auto'

const props = defineProps<{
  seasonKey: SeasonKey // 已解析（自动模式下是当月季节）
  autoLightKey: LightKey // 自动模式下离当前时刻最近的挡位，只用于选项文字
  autoHour: number // 自动模式的当前时刻（0..24）
  today: string // 当天日期 YYYY-MM-DD，显示在顶部握柄处
}>()

const emit = defineEmits<{ hide: []; reshuffle: [] }>()

const REPO_URL = 'https://github.com/canwdev/ascii-artworks'

// 光影只有「手动」时滑块可用：自动 / 固定挡位下只当刻度条看
const manual = computed(() => settings.value.light === 'manual')
// 滑块位置与左侧时刻：手动跟滑块，自动跟真实时间，固定挡位跟该挡位代表时刻
const lightHour = computed(() => {
  const v = settings.value.light
  if (v === 'manual') return settings.value.hour
  if (v === 'auto') return props.autoHour
  return LIGHT_HOURS[v]
})
const clockText = computed(() => formatClock(lightHour.value))
function onHour(e: Event) {
  settings.value.hour = Number((e.target as HTMLInputElement).value)
}

// 某一项是否偏离默认值。滑块给的浮点偶尔带 1e-17 级尾巴，数值容差比一下
function differs<K extends keyof Settings>(key: K): boolean {
  const value = settings.value[key]
  const base = DEFAULT_SETTINGS[key]
  if (typeof value === 'number' && typeof base === 'number') return Math.abs(value - base) > 1e-6
  return value !== base
}

// 行尾重置按钮的显示条件；时刻只在手动模式下有意义，收起时不显示
const dirty = computed(() => ({
  season: differs('season'),
  light: differs('light'),
  hour: manual.value && differs('hour'),
  windSpeed: differs('windSpeed'),
  waveAmp: differs('waveAmp'),
  fontSize: differs('fontSize'),
  lens: differs('lens'),
  showTurbine: differs('showTurbine'),
  turbineX: differs('turbineX'),
  showHouse: differs('showHouse'),
  houseX: differs('houseX'),
  horizon: differs('horizon'),
  celestial: differs('celestial'),
  fpsCap: differs('fpsCap'),
  maxDpr: differs('maxDpr'),
  powerSave: differs('powerSave'),
  desync: differs('desync'),
}))

function resetKey<K extends keyof Settings>(key: K) {
  settings.value[key] = DEFAULT_SETTINGS[key]
}

// 密度滑杆：左疏右密。fontSize 越大格子越大 = 字越稀，
// 所以滑杆位置和存储值是反的，在这里翻一道，设置本身不改语义。
const DENSITY_MIN = 6
const DENSITY_MAX = 24
const density = computed({
  get: () => DENSITY_MIN + DENSITY_MAX - settings.value.fontSize,
  set: (v: number) => {
    settings.value.fontSize = DENSITY_MIN + DENSITY_MAX - v
  },
})

// 行尾的重置按钮：该行偏离默认值才显示（位置始终占着，出现时行不会跳）
const ResetBtn = defineComponent({
  props: {
    show: { type: Boolean, default: false },
    label: { type: String, default: '' },
  },
  emits: ['reset'],
  setup(props, { emit }) {
    return () =>
      h(
        'button',
        {
          class: ['reset', { show: props.show }],
          type: 'button',
          title: `恢复默认${props.label}`,
          'aria-label': `恢复默认${props.label}`,
          tabindex: props.show ? 0 : -1,
          onClick: (e: Event) => {
            // 行是 <label>：不拦下来会连带把下拉 / 滑块也激活
            e.preventDefault()
            e.stopPropagation()
            emit('reset')
          },
        },
        [
          h(
            'svg',
            {
              viewBox: '0 0 16 16',
              fill: 'none',
              stroke: 'currentColor',
              'stroke-width': 1.6,
              'stroke-linecap': 'round',
              'stroke-linejoin': 'round',
              'aria-hidden': 'true',
            },
            [
              h('path', { d: 'M13.2 8a5.2 5.2 0 1 1-1.52-3.68' }),
              h('path', { d: 'M13.6 2v3.5H10.1' }),
            ],
          ),
        ],
      )
  },
})

// 风力拉到 0 = 无风：草静止、风车停转、云不飘。标签也跟着变
const calmWind = computed(() => Math.abs(settings.value.windSpeed) < 0.05)
// 负值 = 向左吹（西风），正值 = 向右吹（东风）
const windLabel = computed(() => (calmWind.value ? '无风' : settings.value.windSpeed < 0 ? '西风' : '东风'))

// 畸变滑块：左凸（地平线 ∩）右凹（地平线 ∪），中间是平的
const lensLabel = computed(() =>
  Math.abs(settings.value.lens) < 0.005 ? '畸变' : settings.value.lens > 0 ? '凹' : '凸',
)

// 帧率上限 / 渲染精度：档位映射表在 state/config.ts
const FPS_LABELS = ['不限', '60', '45', '30', '24', '15', '10', '5']

// 「自动」实际会选中哪个 DPR：与 engine.resize() / render/budget.ts 里的公式保持一致。
// 用 ref 是因为换屏 / 改缩放后 devicePixelRatio 会变，标签要跟着变
const autoDpr = ref(computeAutoDpr())

function computeAutoDpr(): number {
  return autoDprFor(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1)
}

function formatDpr(v: number): string {
  return Number.isInteger(v) ? v.toFixed(1) : String(v)
}

const dprLabels = computed(() =>
  DPR_OPTIONS.map((v) => (v > 0 ? formatDpr(v) : `自动（${formatDpr(autoDpr.value)}）`)),
)

function pickIndex(list: number[], v: number): string {
  const i = list.indexOf(v)
  return String(i < 0 ? 0 : i)
}

const fpsPick = computed({
  get: () => pickIndex(FPS_OPTIONS, settings.value.fpsCap),
  set: (v: string) => {
    settings.value.fpsCap = FPS_OPTIONS[Number(v)] ?? 0
  },
})

const dprPick = computed({
  get: () => pickIndex(DPR_OPTIONS, settings.value.maxDpr),
  set: (v: string) => {
    settings.value.maxDpr = DPR_OPTIONS[Number(v)] ?? 0
  },
})

const panelEl = ref<HTMLDivElement | null>(null)
const gripEl = ref<HTMLDivElement | null>(null)

// 全屏切换（vueuse）：请求 document.documentElement 进入全屏
const { isFullscreen, isSupported: fullscreenSupported, toggle: toggleFullscreen } = useFullscreen()

// 天体只有开 / 关两种状态：关 = 'off'，开 = 'auto'（白天太阳、夜里月亮）
const celestialOn = computed(() => settings.value.celestial !== 'off')
function toggleCelestial() {
  settings.value.celestial = celestialOn.value ? 'off' : 'auto'
}

// 只有顶部握柄可拖：不含面板上内边距，也不含右上角 X
const { x, y, style } = useDraggable(panelEl, {
  handle: gripEl,
  preventDefault: true,
  initialValue: { x: 24, y: 120 },
  onEnd: commit,
})

const MARGIN = 8

// 面板是否真正可见：App.vue 用 v-show 控制，初次运行默认是收起的（display: none）
const visible = computed(() => settings.value.hudEnabled && !settings.value.hidden)

// display: none 时 offsetWidth / offsetHeight 都是 0，此时算出的位置等于「视口宽 - 0」
// 会把面板整个推出屏幕，所以量不到尺寸就干脆跳过。返回是否真的收进了视口
function clampPosition(): boolean {
  const el = panelEl.value
  if (!el || !el.offsetWidth || !el.offsetHeight) return false
  const maxX = Math.max(MARGIN, window.innerWidth - el.offsetWidth - MARGIN)
  const maxY = Math.max(MARGIN, window.innerHeight - el.offsetHeight - MARGIN)
  x.value = Math.min(Math.max(MARGIN, x.value), maxX)
  y.value = Math.min(Math.max(MARGIN, y.value), maxY)
  return true
}

function commit() {
  if (!clampPosition()) return
  settings.value.panelPos = { x: Math.round(x.value), y: Math.round(y.value) }
}

// resize 时把面板收回视口；节流 120ms，避免拖动窗口时每帧重排
const handleResize = useThrottleFn(() => {
  // 换屏 / 改 Windows 缩放后 devicePixelRatio 会变，「自动」括号里的值要跟上
  autoDpr.value = computeAutoDpr()
  commit()
}, 120)
useEventListener(window, 'resize', handleResize)

// 定位只能在面板显示出来之后做（收起状态下量不到尺寸）。
// 首次展开时按默认位置落座，之后每次展开再收一次视口（窗口可能变过大小）
let placed = false
async function place() {
  await nextTick()
  const el = panelEl.value
  if (!el || !el.offsetWidth) return
  if (!placed) {
    placed = true
    const saved = settings.value.panelPos
    if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
      x.value = saved.x
      y.value = saved.y
    } else {
      // 默认：贴着右侧，与收起后的贴边图标（设置按钮）同一水平位置
      x.value = Math.round(window.innerWidth - el.offsetWidth - MARGIN)
      y.value = Math.round(window.innerHeight * 0.8 - el.offsetHeight / 2)
    }
  }
  commit()
}

watch(visible, (on) => {
  if (on) place()
})

onMounted(() => {
  if (visible.value) place()
})
</script>

<template>
  <div ref="panelEl" class="panel" :style="style">
    <div class="head">
      <a
        class="corner left"
        :href="REPO_URL"
        target="_blank"
        rel="noopener noreferrer"
        title="GitHub 仓库"
        aria-label="GitHub 仓库"
      >
        <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path
            d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"
          />
        </svg>
      </a>
      <div ref="gripEl" class="grip" title="拖动面板">{{ props.today }}</div>
      <button
        class="corner"
        type="button"
        title="收起面板"
        aria-label="收起面板"
        @click="emit('hide')"
      >
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3.4 3.4 8.6 8.6M8.6 3.4 3.4 8.6" />
        </svg>
      </button>
    </div>

    <label class="field">
      <span>季节</span>
      <span class="pick">
        <select v-model="settings.season" aria-label="季节">
          <option value="auto">自动 · {{ SEASONS[props.seasonKey].label }}</option>
          <option v-for="key in SEASON_KEYS" :key="key" :value="key">{{ SEASONS[key].label }}</option>
        </select>
      </span>
      <ResetBtn :show="dirty.season" label="季节" @reset="resetKey('season')" />
    </label>

    <label class="field">
      <span>光影</span>
      <span class="pick">
        <select v-model="settings.light" aria-label="光影">
          <option value="auto">自动 · {{ LIGHTS[props.autoLightKey].label }}</option>
          <option value="manual">手动</option>
          <option v-for="key in LIGHT_KEYS" :key="key" :value="key">{{ LIGHTS[key].label }} · {{ formatClock(LIGHT_HOURS[key]) }}</option>
        </select>
      </span>
      <ResetBtn :show="dirty.light" label="光影" @reset="resetKey('light')" />
    </label>

    <label class="slider hour">
      <span class="clock">{{ clockText }}</span>
      <input
        type="range"
        min="0"
        max="23.98"
        step="0.02"
        :value="lightHour"
        :disabled="!manual"
        aria-label="时刻（24 小时制）"
        @input="onHour"
      />
      <ResetBtn :show="dirty.hour" label="时刻" @reset="resetKey('hour')" />
    </label>

    <div class="sep"></div>

    <label class="slider">
      <span :title="calmWind ? '无风' : settings.windSpeed < 0 ? '向左吹' : '向右吹'">{{ windLabel }}</span>
      <input
        v-model.number="settings.windSpeed"
        type="range"
        min="-2.8"
        max="2.8"
        step="0.1"
        aria-label="风力（负值向左）"
      />
      <ResetBtn :show="dirty.windSpeed" label="风力" @reset="resetKey('windSpeed')" />
    </label>
    <label class="slider">
      <span>波纹</span>
      <input v-model.number="settings.waveAmp" type="range" min="0.3" max="2.2" step="0.1" aria-label="波纹" />
      <ResetBtn :show="dirty.waveAmp" label="波纹" @reset="resetKey('waveAmp')" />
    </label>
    <label class="slider">
      <span>密度</span>
      <input v-model.number="density" type="range" :min="DENSITY_MIN" :max="DENSITY_MAX" step="1" aria-label="密度（左疏右密）" />
      <ResetBtn :show="dirty.fontSize" label="密度" @reset="resetKey('fontSize')" />
    </label>
    <label class="slider">
      <span :title="lensLabel">{{ lensLabel }}</span>
      <input v-model.number="settings.lens" type="range" min="-0.4" max="0.6" step="0.01" aria-label="镜头畸变（左凸右凹）" />
      <ResetBtn :show="dirty.lens" label="镜头畸变" @reset="resetKey('lens')" />
    </label>

    <div class="sep"></div>

    <div class="row">
      <button
        class="row-toggle"
        type="button"
        role="switch"
        :aria-checked="settings.showTurbine"
        @click="settings.showTurbine = !settings.showTurbine"
      >
        <span>风车</span>
        <span class="switch" :class="{ on: settings.showTurbine }" aria-hidden="true"><i></i></span>
      </button>
      <ResetBtn :show="dirty.showTurbine" label="风车" @reset="resetKey('showTurbine')" />
    </div>

    <label v-if="settings.showTurbine" class="slider">
      <span>位置</span>
      <input
        v-model.number="settings.turbineX"
        type="range"
        min="0.15"
        max="0.9"
        step="0.01"
        aria-label="风车位置（左到右）"
      />
      <ResetBtn :show="dirty.turbineX" label="风车位置" @reset="resetKey('turbineX')" />
    </label>

    <div class="row">
      <button
        class="row-toggle"
        type="button"
        role="switch"
        :aria-checked="settings.showHouse"
        @click="settings.showHouse = !settings.showHouse"
      >
        <span>木屋</span>
        <span class="switch" :class="{ on: settings.showHouse }" aria-hidden="true"><i></i></span>
      </button>
      <ResetBtn :show="dirty.showHouse" label="木屋" @reset="resetKey('showHouse')" />
    </div>

    <label v-if="settings.showHouse" class="slider">
      <span>位置</span>
      <input
        v-model.number="settings.houseX"
        type="range"
        min="0.08"
        max="0.9"
        step="0.01"
        aria-label="木屋位置（左到右）"
      />
      <ResetBtn :show="dirty.houseX" label="木屋位置" @reset="resetKey('houseX')" />
    </label>

    <div class="row">
      <button
        class="row-toggle"
        type="button"
        role="switch"
        :aria-checked="celestialOn"
        @click="toggleCelestial"
      >
        <span>天体</span>
        <span class="switch" :class="{ on: celestialOn }" aria-hidden="true"><i></i></span>
      </button>
      <ResetBtn :show="dirty.celestial" label="天体" @reset="resetKey('celestial')" />
    </div>

    <label class="slider" title="地平线高度：往上抬 = 天空变窄、田地变宽">
      <span>地平线</span>
      <input
        v-model.number="settings.horizon"
        type="range"
        min="0.18"
        max="0.78"
        step="0.005"
        aria-label="地平线高度"
      />
      <ResetBtn :show="dirty.horizon" label="地平线" @reset="resetKey('horizon')" />
    </label>

    <div class="sep"></div>

    <label class="field" title="帧率上限：不限 = 跟随刷新率；其余吸附到刷新率的整数分之一，节奏才均匀">
      <span>帧率</span>
      <span class="pick">
        <select v-model="fpsPick" aria-label="帧率上限">
          <option v-for="(label, i) in FPS_LABELS" :key="label" :value="String(i)">{{ label }}</option>
        </select>
      </span>
      <ResetBtn :show="dirty.fpsCap" label="帧率" @reset="resetKey('fpsCap')" />
    </label>

    <label class="field" title="渲染精度：自动 = 跟随屏幕 DPR（封顶 2）；其余是绝对 DPR——高于屏幕原生就是超采样（更锐），低于就是降采样（更省 GPU）">
      <span>精度</span>
      <span class="pick">
        <select v-model="dprPick" aria-label="渲染精度">
          <option v-for="(label, i) in dprLabels" :key="label" :value="String(i)">{{ label }}</option>
        </select>
      </span>
      <ResetBtn :show="dirty.maxDpr" label="渲染精度" @reset="resetKey('maxDpr')" />
    </label>

    <div class="row">
      <button
        class="row-toggle"
        type="button"
        role="switch"
        title="省电：连续 5 分钟没人碰过画面就把帧率降到 5fps（一动鼠标就回到设置的帧率）。壁纸绝大多数时间都该待在这一档"
        :aria-checked="settings.powerSave"
        @click="settings.powerSave = !settings.powerSave"
      >
        <span>省电</span>
        <span class="switch" :class="{ on: settings.powerSave }" aria-hidden="true"><i></i></span>
      </button>
      <ResetBtn :show="dirty.powerSave" label="省电" @reset="resetKey('powerSave')" />
    </div>

    <div class="row">
      <button
        class="row-toggle"
        type="button"
        role="switch"
        title="直绘合成（desynchronized canvas）：少一次合成器拷贝，省一点常驻开销；刷新页面后生效。个别驱动上可能出现撕裂，遇到就关掉"
        :aria-checked="settings.desync"
        @click="settings.desync = !settings.desync"
      >
        <span>直绘</span>
        <span class="switch" :class="{ on: settings.desync }" aria-hidden="true"><i></i></span>
      </button>
      <ResetBtn :show="dirty.desync" label="直绘" @reset="resetKey('desync')" />
    </div>

    <div class="sep"></div>

    <div class="actions">
      <button
        class="icon-btn"
        :class="{ on: settings.paused }"
        :title="settings.paused ? '继续' : '暂停'"
        :aria-label="settings.paused ? '继续' : '暂停'"
        @click="settings.paused = !settings.paused"
      >
        <svg v-if="settings.paused" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <path d="M3.2 1.8 10 6l-6.8 4.2z" />
        </svg>
        <svg v-else viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <rect x="3" y="2" width="2.2" height="8" rx="0.6" />
          <rect x="6.8" y="2" width="2.2" height="8" rx="0.6" />
        </svg>
      </button>

      <button
        class="icon-btn"
        type="button"
        title="重新洗牌（换一屏星、云、远山）"
        aria-label="重新洗牌"
        @click="emit('reshuffle')"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">
          <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.4" />
          <circle cx="5.7" cy="5.7" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="10.3" cy="10.3" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
        </svg>
      </button>

      <button
        v-if="fullscreenSupported"
        class="icon-btn"
        :class="{ on: isFullscreen }"
        type="button"
        :title="isFullscreen ? '退出全屏' : '全屏'"
        :aria-label="isFullscreen ? '退出全屏' : '全屏'"
        @click="toggleFullscreen"
      >
        <svg v-if="isFullscreen" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M6.4 2.2v4.2H2.2M9.6 13.8V9.6h4.2M9.6 2.2v4.2h4.2M6.4 13.8V9.6H2.2" />
        </svg>
        <svg v-else viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2.2 6V2.2H6M13.8 10v3.8H10M10 2.2h3.8V6M6 13.8H2.2V10" />
        </svg>
      </button>
    </div>
  </div>
</template>
