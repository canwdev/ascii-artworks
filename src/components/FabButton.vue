<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { useDraggable, useEventListener, useThrottleFn } from '@vueuse/core'
import { settings } from '../state/config'

const emit = defineEmits<{ show: [] }>()

const fabEl = ref<HTMLButtonElement | null>(null)
const MARGIN = 12

const { x, y, style, isDragging } = useDraggable(fabEl, {
  preventDefault: true,
  initialValue: { x: 0, y: 0 },
  onEnd: snapToEdge,
})

function size() {
  const el = fabEl.value
  // 齿轮被隐藏（hudEnabled 关掉）时 offsetWidth 是 0，退回设计尺寸，
  // 并乘上当前 HUD 缩放（--hud），否则 4K 上算出来的停靠位置会偏
  const base = Math.round(34 * hudScale())
  return { w: el?.offsetWidth || base, h: el?.offsetHeight || base }
}

function hudScale(): number {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hud'))
  return Number.isFinite(v) && v > 0 ? v : 1
}

function clampY() {
  const { h } = size()
  y.value = Math.min(Math.max(MARGIN, y.value), Math.max(MARGIN, window.innerHeight - h - MARGIN))
}

// 收起后的默认位置：贴右边，垂直中心落在屏幕高度 80% 处（距底部 20%）
function anchorToRight() {
  const { w, h } = size()
  x.value = Math.round(window.innerWidth - w - MARGIN)
  y.value = Math.round(window.innerHeight * 0.8 - h / 2)
  persist()
}

function snapToEdge() {
  const { w } = size()
  const left = x.value
  const right = window.innerWidth - x.value - w
  x.value = left < right ? MARGIN : Math.round(window.innerWidth - w - MARGIN)
  clampY()
  persist()
}

function persist() {
  settings.value.fabPos = { x: Math.round(x.value), y: Math.round(y.value) }
}

onMounted(async () => {
  await nextTick()
  const saved = settings.value.fabPos
  if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
    x.value = saved.x
    y.value = saved.y
    clampY()
  } else {
    anchorToRight()
  }
})

// 窗口尺寸变化（节流 120ms）：重新吸附到最近的边，并把 y 收回视口
const handleResize = useThrottleFn(() => snapToEdge(), 120)
useEventListener(window, 'resize', handleResize)

// 每次「收起」都回到贴边位置（之后仍可拖动，位置会被记住）
watch(
  () => settings.value.hidden,
  async (hidden) => {
    if (!hidden) return
    await nextTick()
    anchorToRight()
  },
)

// 拖完松手不应该顺带触发「展开」
let downAt: { x: number; y: number } | null = null
let moved = false

function onPointerDown(e: PointerEvent) {
  downAt = { x: e.clientX, y: e.clientY }
  moved = false
}

function onPointerUp(e: PointerEvent) {
  if (!downAt) return
  moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4
  downAt = null
}

function onClick() {
  if (moved || isDragging.value) {
    moved = false
    return
  }
  emit('show')
}
</script>

<template>
  <button
    ref="fabEl"
    class="fab"
    :style="style"
    type="button"
    title="展开控制面板"
    aria-label="展开控制面板"
    @pointerdown="onPointerDown"
    @pointerup="onPointerUp"
    @click="onClick"
  >
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true">
      <path d="M2 4.2h12M2 8h12M2 11.8h12" opacity="0.55" />
      <circle cx="5.4" cy="4.2" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="10.6" cy="8" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="7" cy="11.8" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  </button>
</template>
