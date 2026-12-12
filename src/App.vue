<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useDocumentVisibility, useNow, useWindowFocus } from '@vueuse/core'
import { AnemoiEngine } from './render/engine.js'
import { settings } from './state/config.js'
import { autoLightKey, autoSeasonKey } from './state/auto.js'
import HudPanel from './components/HudPanel.vue'
import FabButton from './components/FabButton.vue'

const canvas = ref(null)
let engine = null

// 自动模式每 30 秒重算一次：跨过整点会自动换光影，跨月自动换季（带 1.5s 渐变）
const now = useNow({ interval: 30_000 })
// 页面不可见（切到后台标签页）或窗口失焦时自动暂停，回到前台自动继续
const visibility = useDocumentVisibility()
const focused = useWindowFocus()
const foreground = computed(() => visibility.value === 'visible' && focused.value)

const seasonKey = computed(() => (settings.value.season === 'auto' ? autoSeasonKey(now.value) : settings.value.season))
const lightKey = computed(() => (settings.value.light === 'auto' ? autoLightKey(now.value) : settings.value.light))

onMounted(() => {
  engine = new AnemoiEngine(canvas.value)
  engine.setSeason(seasonKey.value)
  engine.setLight(lightKey.value)
  engine.setWindSpeed(settings.value.windSpeed)
  engine.setWaveAmp(settings.value.waveAmp)
  engine.setDensity(settings.value.fontSize)
  engine.setPaused(settings.value.paused)
  engine.setLightAuto(settings.value.light === 'auto')
  engine.setShowTurbine(settings.value.showTurbine)
  engine.setCelestial(settings.value.celestial)
  engine.start()
  if (!foreground.value) engine.stop()
  window.__anemoi = engine
})

onUnmounted(() => {
  engine?.dispose()
  engine = null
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
