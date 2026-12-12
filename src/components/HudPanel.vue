<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useDraggable } from '@vueuse/core'
import { settings } from '../state/config.js'
import { SEASONS, LIGHTS, SEASON_KEYS, LIGHT_KEYS } from '../state/palette.js'

const props = defineProps({
  seasonKey: { type: String, required: true }, // 已解析（自动模式下是当月季节）
  lightKey: { type: String, required: true }, // 已解析（自动模式下是当前时段）
})

const emit = defineEmits(['hide'])

const panelEl = ref(null)
const gripEl = ref(null)

const { x, y, style } = useDraggable(panelEl, {
  handle: gripEl,
  preventDefault: true,
  initialValue: { x: 24, y: 120 },
  onEnd: commit,
})

const MARGIN = 8

function clampPosition() {
  const el = panelEl.value
  if (!el) return
  const maxX = Math.max(MARGIN, window.innerWidth - el.offsetWidth - MARGIN)
  const maxY = Math.max(MARGIN, window.innerHeight - el.offsetHeight - MARGIN)
  x.value = Math.min(Math.max(MARGIN, x.value), maxX)
  y.value = Math.min(Math.max(MARGIN, y.value), maxY)
}

function commit() {
  clampPosition()
  settings.value.panelPos = { x: Math.round(x.value), y: Math.round(y.value) }
}

onMounted(async () => {
  await nextTick()
  const el = panelEl.value
  const saved = settings.value.panelPos
  if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
    x.value = saved.x
    y.value = saved.y
  } else {
    // 默认：底部居中（与原版 HUD 的位置一致）
    x.value = Math.round((window.innerWidth - el.offsetWidth) / 2)
    y.value = Math.round(window.innerHeight - el.offsetHeight - 24)
  }
  clampPosition()
  window.addEventListener('resize', clampPosition)
})

onBeforeUnmount(() => window.removeEventListener('resize', clampPosition))
</script>

<template>
  <div ref="panelEl" class="panel" :style="style">
    <div ref="gripEl" class="grip" title="拖动面板"><i></i><i></i><i></i></div>

    <label class="field">
      <span>季节</span>
      <span class="pick">
        <select v-model="settings.season" aria-label="季节">
          <option value="auto">自动 · {{ SEASONS[props.seasonKey].label }}</option>
          <option v-for="key in SEASON_KEYS" :key="key" :value="key">{{ SEASONS[key].label }}</option>
        </select>
      </span>
    </label>

    <label class="field">
      <span>光影</span>
      <span class="pick">
        <select v-model="settings.light" aria-label="光影">
          <option value="auto">自动 · {{ LIGHTS[props.lightKey].label }}</option>
          <option v-for="key in LIGHT_KEYS" :key="key" :value="key">{{ LIGHTS[key].label }}</option>
        </select>
      </span>
    </label>

    <div class="sep"></div>

    <label class="slider">
      <span>风力</span>
      <input v-model.number="settings.windSpeed" type="range" min="0.2" max="2.8" step="0.1" aria-label="风力" />
    </label>
    <label class="slider">
      <span>波纹</span>
      <input v-model.number="settings.waveAmp" type="range" min="0.3" max="2.2" step="0.1" aria-label="波纹" />
    </label>
    <label class="slider">
      <span>密度</span>
      <input v-model.number="settings.fontSize" type="range" min="11" max="20" step="1" aria-label="密度" />
    </label>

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

      <button class="icon-btn" title="收起面板" aria-label="收起面板" @click="emit('hide')">
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4.6 2.4 8.2 6l-3.6 3.6" />
        </svg>
      </button>
    </div>
  </div>
</template>
