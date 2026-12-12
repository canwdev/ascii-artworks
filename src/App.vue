<script setup>
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { AnemoiEngine } from './render/engine.js'
import { SEASONS, LIGHTS, SEASON_KEYS, LIGHT_KEYS } from './state/palette.js'
import { settings, loadConfig } from './state/config.js'

const canvas = ref(null)
const isFullscreen = ref(false)
let engine = null

loadConfig()

onMounted(() => {
  engine = new AnemoiEngine(canvas.value)
  engine.setSeason(settings.seasonKey)
  engine.setLight(settings.lightKey)
  engine.setWindSpeed(settings.windSpeed)
  engine.setWaveAmp(settings.waveAmp)
  engine.setDensity(settings.fontSize)
  engine.setPaused(settings.paused)
  engine.start()
  window.__anemoi = engine

  document.addEventListener('fullscreenchange', onFullscreenChange)
})

onUnmounted(() => {
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  engine?.dispose()
  engine = null
})

watch(
  () => settings.windSpeed,
  (v) => engine?.setWindSpeed(v),
)
watch(
  () => settings.waveAmp,
  (v) => engine?.setWaveAmp(v),
)
watch(
  () => settings.fontSize,
  (v) => engine?.setDensity(v),
)
watch(
  () => settings.paused,
  (v) => engine?.setPaused(v),
)
watch(
  () => settings.seasonKey,
  (v) => engine?.setSeason(v),
)
watch(
  () => settings.lightKey,
  (v) => engine?.setLight(v),
)

function onFullscreenChange() {
  isFullscreen.value = Boolean(document.fullscreenElement)
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {})
  } else {
    document.exitFullscreen?.().catch(() => {})
  }
}
</script>

<template>
  <canvas id="ascii-canvas" ref="canvas" aria-label="ASCII 四季波纹麦田动态壁纸"></canvas>

  <div class="hud-wrapper" :class="{ 'hidden-ui': settings.hudHidden }">
    <div class="hud-panel">
      <div class="hud-row">
        <div class="group">
          <span class="group-label">季节</span>
          <button
            v-for="key in SEASON_KEYS"
            :key="key"
            class="btn"
            :class="{ active: settings.seasonKey === key }"
            @click="settings.seasonKey = key"
          >
            {{ SEASONS[key].label }}
          </button>
        </div>

        <div class="divider"></div>

        <div class="group">
          <span class="group-label">光影</span>
          <button
            v-for="key in LIGHT_KEYS"
            :key="key"
            class="btn"
            :class="{ active: settings.lightKey === key }"
            @click="settings.lightKey = key"
          >
            {{ LIGHTS[key].label }}
          </button>
        </div>
      </div>

      <div class="hud-row">
        <div class="slider-group">
          <label class="control-item">
            <span>风力</span>
            <input v-model.number="settings.windSpeed" type="range" min="0.2" max="2.8" step="0.1" />
          </label>
          <label class="control-item">
            <span>波纹</span>
            <input v-model.number="settings.waveAmp" type="range" min="0.3" max="2.2" step="0.1" />
          </label>
          <label class="control-item">
            <span>密度</span>
            <input v-model.number="settings.fontSize" type="range" min="11" max="20" step="1" />
          </label>
        </div>

        <div class="divider"></div>

        <div class="group">
          <button class="btn" :class="{ active: settings.paused }" @click="settings.paused = !settings.paused">
            {{ settings.paused ? '继续' : '暂停' }}
          </button>
          <button class="btn" @click="settings.hudHidden = true">隐藏控制栏</button>
          <button class="btn" @click="toggleFullscreen">{{ isFullscreen ? '退出全屏' : '全屏' }}</button>
        </div>
      </div>
    </div>
  </div>

  <button class="restore-btn" :class="{ visible: settings.hudHidden }" @click="settings.hudHidden = false">
    显示控制栏
  </button>
</template>
