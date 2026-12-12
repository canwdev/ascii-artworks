<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useDocumentVisibility, useIntervalFn, useNow, useWindowFocus } from '@vueuse/core'
import { AnemoiEngine } from './render/engine'
import { settings } from './state/config'
import { autoLightKey, autoSeasonKey } from './state/auto'
import HudPanel from './components/HudPanel.vue'
import FabButton from './components/FabButton.vue'

const canvas = ref<HTMLCanvasElement | null>(null)
let engine: AnemoiEngine | null = null

// 自动模式每 30 秒重算一次：跨过整点会自动换光影，跨月自动换季（带 1.5s 渐变）
// （vueuse v15 的 useNow 不再收 interval，改由 scheduler 控制刷新节奏）
const now = useNow({ scheduler: (cb) => useIntervalFn(cb, 30_000, { immediate: true }) })
// 页面不可见（切到后台标签页）或窗口失焦时自动暂停，回到前台自动继续
const visibility = useDocumentVisibility()
const focused = useWindowFocus()
const foreground = computed(() => visibility.value === 'visible' && focused.value)

const seasonKey = computed(() => (settings.value.season === 'auto' ? autoSeasonKey(now.value) : settings.value.season))
const lightKey = computed(() => (settings.value.light === 'auto' ? autoLightKey(now.value) : settings.value.light))

onMounted(() => {
  const eng = new AnemoiEngine(canvas.value as HTMLCanvasElement)
  engine = eng
  eng.setSeason(seasonKey.value)
  eng.setLight(lightKey.value)
  eng.setWindSpeed(settings.value.windSpeed)
  eng.setWaveAmp(settings.value.waveAmp)
  eng.setDensity(settings.value.fontSize)
  eng.setPaused(settings.value.paused)
  eng.setLightAuto(settings.value.light === 'auto')
  eng.setShowTurbine(settings.value.showTurbine)
  eng.setCelestial(settings.value.celestial)
  eng.start()
  if (!foreground.value) eng.stop()
  window.__anemoi = eng
})

onUnmounted(() => {
  engine?.dispose()
  engine = null
  window.__anemoi = undefined
})

watch(foreground, (on) => {
  if (!engine) return
  if (on) engine.start()
  else engine.stop()
})

watch(seasonKey, (v) => engine?.setSeason(v))
watch(lightKey, (v) => engine?.setLight(v))
watch(
  () => settings.value.light,
  (v) => engine?.setLightAuto(v === 'auto'),
)
watch(
  () => settings.value.windSpeed,
  (v) => engine?.setWindSpeed(v),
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
  () => settings.value.celestial,
  (v) => engine?.setCelestial(v),
)
</script>

<template>
  <canvas id="ascii-canvas" ref="canvas" aria-label="ASCII 四季波纹麦田动态壁纸"></canvas>

  <HudPanel
    v-show="!settings.hidden"
    :season-key="seasonKey"
    :light-key="lightKey"
    @hide="settings.hidden = true"
  />

  <FabButton @show="settings.hidden = false" />
</template>
