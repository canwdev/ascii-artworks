<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useDocumentVisibility, useIntervalFn, useNow } from '@vueuse/core'
import { AnemoiEngine } from './render/engine'
import { settings, resetSettings } from './state/config'
import { autoLightKey, autoSeasonKey, clockHour, formatDate } from './state/auto'
import { lightFrames } from './state/palette'
import { sunTimes } from './state/solar'
import HudPanel from './components/HudPanel.vue'
import FabButton from './components/FabButton.vue'

const canvas = ref<HTMLCanvasElement | null>(null)
let engine: AnemoiEngine | null = null

// 自动模式每 15 秒重算一次：时刻是连续的，光影会自己滑过去（跨月还会换季）
// （vueuse v15 的 useNow 不再收 interval，改由 scheduler 控制刷新节奏）
const now = useNow({ scheduler: (cb) => useIntervalFn(cb, 15_000, { immediate: true }) })
// 只在页面真正不可见（切到后台标签页 / 最小化）时自动暂停，回到前台自动继续。
// 不复用 useWindowFocus：仅仅失焦（例如点到别的窗口）不该停帧。
const visibility = useDocumentVisibility()
const foreground = computed(() => visibility.value === 'visible')

const seasonKey = computed(() => (settings.value.season === 'auto' ? autoSeasonKey(now.value) : settings.value.season))
// 当天的日出 / 日落，以及据此铺出来的光位关键帧（冬至落日 16:49、夏至 19:11）：
// 引擎自己也会算一份（它得按真实时间跑），这边只给面板显示用
const place = computed(() => ({ lat: settings.value.lat, lon: settings.value.lon }))
const sun = computed(() => sunTimes(now.value, place.value))
const frames = computed(() => lightFrames(sun.value))
const autoHour = computed(() => clockHour(now.value))
// 自动模式下当前最接近的挡位（只用来给面板上的选项起名字）
const autoLight = computed(() => autoLightKey(autoHour.value, frames.value))
const today = computed(() => formatDate(now.value))

onMounted(() => {
  const eng = new AnemoiEngine(canvas.value as HTMLCanvasElement)
  engine = eng
  eng.setSeason(seasonKey.value)
  eng.setHour(settings.value.hour)
  eng.setPlace(settings.value.lat, settings.value.lon)
  eng.setLightMode(settings.value.light)
  eng.setWindSpeed(settings.value.windSpeed)
  eng.setWindAuto(settings.value.windAuto)
  eng.setWaveAmp(settings.value.waveAmp)
  eng.setDensity(settings.value.fontSize)
  eng.setPaused(settings.value.paused)
  eng.setShowTurbine(settings.value.showTurbine)
  eng.setTurbineX(settings.value.turbineX)
  eng.setShowHouse(settings.value.showHouse)
  eng.setHouseX(settings.value.houseX)
  eng.setShowSmoke(settings.value.showSmoke)
  // 点烟囱 = 切冒烟开关（写回 settings，useStorage 自动持久化）
  eng.onChimneyClick = () => {
    settings.value.showSmoke = !settings.value.showSmoke
  }
  eng.setTurbineSpin(settings.value.turbineSpin)
  eng.setHouseLights(settings.value.houseLights)
  // 点房子 = 开 / 关灯（同样写回 settings，自动持久化）
  eng.onHouseClick = () => {
    settings.value.houseLights = !settings.value.houseLights
  }
  // 点风车 = 切转 / 停（同样写回 settings，自动持久化）
  eng.onTurbineClick = () => {
    settings.value.turbineSpin = !settings.value.turbineSpin
  }
  eng.setHorizon(settings.value.horizon)
  eng.setCelestial(settings.value.celestial)
  eng.setLens(settings.value.lens)
  eng.setCrt(settings.value.crt)
  eng.setCrtTuning(settings.value.crtTune)
  eng.setMaxDpr(settings.value.maxDpr)
  eng.setFpsCap(settings.value.fpsCap)
  eng.start()
  if (!foreground.value) eng.stop()
  window.__anemoi = eng
  window.__anemoiReset = resetSettings

  // 控制台提示：按行列出最常用的入口
  console.info(
    [
      '[anemoi] 控制台可调：',
      '  __anemoi.setSpeed(20)  时间倍率（1 = 正常）',
      '  __anemoi.reshuffle()   换一屏',
      '  __anemoi.setPlace(23.1, 113.3)  改经纬度（影响日出日落）',
      '  __anemoiReset()        恢复默认设置',
    ].join('\n'),
  )
})

onUnmounted(() => {
  engine?.dispose()
  engine = null
  window.__anemoi = undefined
  window.__anemoiReset = undefined
})

// 重新洗牌：换一屏（星星 / 云 / 远山 / 草簇纹路 / 星座 / 鸟群都重新抽）
function reshuffle() {
  engine?.reshuffle()
}


watch(foreground, (on) => {
  if (!engine) return
  if (on) {
    // 回到前台先校准一次日期 / 季节（挂起一天后别等下一次 15s 轮询才换季）
    now.value = new Date()
    engine.start()
  } else {
    engine.stop()
  }
})

watch(seasonKey, (v) => engine?.setSeason(v))
watch(
  () => settings.value.light,
  (v) => engine?.setLightMode(v),
)
watch(
  () => settings.value.hour,
  (v) => engine?.setHour(v),
)
watch(
  () => settings.value.windSpeed,
  (v) => engine?.setWindSpeed(v),
)
watch(
  () => settings.value.windAuto,
  (v) => engine?.setWindAuto(v),
)
watch(
  () => settings.value.waveAmp,
  (v) => engine?.setWaveAmp(v),
)
watch(
  () => settings.value.fontSize,
  (v) => engine?.setDensity(v),
)
watch(
  () => settings.value.paused,
  (v) => engine?.setPaused(v),
)
watch(
  () => settings.value.showTurbine,
  (v) => engine?.setShowTurbine(v),
)
watch(
  () => settings.value.turbineX,
  (v) => engine?.setTurbineX(v),
)
watch(
  () => settings.value.turbineSpin,
  (v) => engine?.setTurbineSpin(v),
)
watch(
  () => settings.value.houseLights,
  (v) => engine?.setHouseLights(v),
)
watch(
  () => settings.value.showHouse,
  (v) => engine?.setShowHouse(v),
)
watch(
  () => settings.value.houseX,
  (v) => engine?.setHouseX(v),
)
watch(
  () => settings.value.showSmoke,
  (v) => engine?.setShowSmoke(v),
)
watch(
  () => settings.value.horizon,
  (v) => engine?.setHorizon(v),
)
watch(
  () => settings.value.celestial,
  (v) => engine?.setCelestial(v),
)
watch(
  () => settings.value.lens,
  (v) => engine?.setLens(v),
)
watch(
  () => settings.value.crt,
  (v) => engine?.setCrt(v),
)
watch(
  () => settings.value.crtTune,
  (v) => engine?.setCrtTuning(v),
  { deep: true },
)
watch([() => settings.value.lat, () => settings.value.lon], ([lat, lon]) => engine?.setPlace(lat, lon))
watch(
  () => settings.value.maxDpr,
  (v) => engine?.setMaxDpr(v),
)
watch(
  () => settings.value.fpsCap,
  (v) => engine?.setFpsCap(v),
)
</script>

<template>
  <canvas id="ascii-canvas" ref="canvas" aria-label="anemoi · 一片会呼吸的 ASCII 麦田"></canvas>

  <HudPanel
    v-show="settings.hudEnabled && !settings.hidden"
    :season-key="seasonKey"
    :auto-light-key="autoLight"
    :auto-hour="autoHour"
    :light-frames="frames"
    :today="today"
    @hide="settings.hidden = true"
    @reshuffle="reshuffle"
  />

  <FabButton v-show="settings.hudEnabled && settings.hidden" @show="settings.hidden = false" />
</template>
