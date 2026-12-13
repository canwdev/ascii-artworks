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
  onStart: beginDrag,
  onEnd: endDrag,
})

// 松手吸附到最近的边时用 CSS 过渡滑过去；拖拽过程中不能有过渡，否则会跟手延迟
const snapping = ref(false)
let snapTimer: number | undefined

function beginDrag() {
  window.clearTimeout(snapTimer)
  snapping.value = false
}

function endDrag() {
  snapping.value = true
  snapToEdge()
  window.clearTimeout(snapTimer)
  snapTimer = window.setTimeout(() => {
    snapping.value = false
  }, 320)
}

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

function maxX(): number {
  const { w } = size()
  return Math.max(MARGIN, Math.round(window.innerWidth - w - MARGIN))
}

function maxY(): number {
  const { h } = size()
  return Math.max(MARGIN, Math.round(window.innerHeight - h - MARGIN))
}

function clampY() {
  y.value = Math.min(Math.max(MARGIN, y.value), maxY())
}

function clampX() {
  x.value = Math.min(Math.max(MARGIN, x.value), maxX())
}

// 收起后的默认位置：贴右边，垂直中心落在屏幕高度 80% 处（距底部 20%）
function anchorToRight() {
  const { w, h } = size()
  x.value = Math.round(window.innerWidth - w - MARGIN)
  y.value = Math.round(window.innerHeight * 0.8 - h / 2)
  persist()
}

// 吸附到最近的一条边：左右上下四条边里挑距离最小的，只动那条边对应的坐标
function snapToEdge() {
  const mx = maxX()
  const my = maxY()
  const left = x.value - MARGIN
  const right = mx - x.value
  const top = y.value - MARGIN
  const bottom = my - y.value
  const min = Math.min(left, right, top, bottom)
  if (min === top || min === bottom) {
    y.value = min === top ? MARGIN : my
    clampX()
  } else {
    x.value = min === left ? MARGIN : mx
    clampY()
  }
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
    clampX()
    clampY()
  } else {
    anchorToRight()
  }
})

// 窗口尺寸变化（节流 120ms）：重新吸附到最近的边，并把位置收回视口
const handleResize = useThrottleFn(() => snapToEdge(), 120)
useEventListener(window, 'resize', handleResize)

// 收起时恢复上次拖到的位置（只有从未拖动过、fabPos 为空的才贴回默认位置）
watch(
  () => settings.value.hidden,
  async (hidden) => {
    if (!hidden) return
    await nextTick()
    const saved = settings.value.fabPos
    if (!saved || typeof saved.x !== 'number' || typeof saved.y !== 'number') {
      anchorToRight()
      return
    }
    x.value = saved.x
    y.value = saved.y
    snapToEdge()
  },
)

// 淡出完全交给 CSS 动画：一出现就从 1 连续 5s 渐变到 0.1。
// 重新出现（刷新 / 面板收起）时切换动画名 a / b，强制重播。
const fadeA = ref(true)

watch(
  () => settings.value.hudEnabled && settings.value.hidden,
  (visible) => {
    if (visible) fadeA.value = !fadeA.value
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
    :class="[fadeA ? 'fading-a' : 'fading-b', { snapping }]"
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
