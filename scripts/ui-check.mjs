// UI 回归：竖版面板 / 拖拽 / 收起贴边 / hover 透明度 / 持久化 / 自动模式
import puppeteer from 'puppeteer-core'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const url = pathToFileURL(path.resolve('dist/index.html')).href
const b = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: ['--headless=new', '--no-sandbox'],
})
const p = await b.newPage()
await p.setViewport({ width: 1440, height: 810 })
const errs = []
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message))
p.on('console', async (m) => {
  if (m.type() !== 'error') return
  const o = []
  for (const a of m.args()) {
    try { o.push(await a.evaluate((v) => (v instanceof Error ? v.stack : String(v)))) } catch { /* noop */ }
  }
  errs.push('console: ' + o.join(' '))
})

await p.goto(url, { waitUntil: 'load' })
await new Promise((r) => setTimeout(r, 1200))

const box = (sel) => p.$eval(sel, (el) => {
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
})

const state = () => p.evaluate(() => ({
  hidden: window.__anemoi && document.querySelector('.panel') ?
    getComputedStyle(document.querySelector('.panel')).display === 'none' ||
    document.querySelector('.panel').style.display === 'none' : null,
  panelDisplay: getComputedStyle(document.querySelector('.panel')).display,
  fabDisplay: getComputedStyle(document.querySelector('.fab')).display,
  fabOpacity: getComputedStyle(document.querySelector('.fab')).opacity,
  selects: [...document.querySelectorAll('.pick select')].map((s) => s.options[s.selectedIndex].text),
  stored: JSON.parse(localStorage.getItem('anemoi.config.v2') || 'null'),
  seasonKey: window.__anemoi?.seasonKey,
  lightKey: window.__anemoi?.lightKey,
  engineSeason: window.__anemoi?.season?.label,
}))

const initial = await state()
const panelBox0 = await box('.panel')

// 1) 拖动面板（按住顶部 grip 往右下拖）
const grip = await box('.grip')
const gx = grip.x + grip.w / 2
const gy = grip.y + grip.h / 2
await p.mouse.move(gx, gy)
await p.mouse.down()
await p.mouse.move(gx + 160, gy - 220, { steps: 12 })
await p.mouse.up()
await new Promise((r) => setTimeout(r, 400))
const panelBox1 = await box('.panel')
const afterDrag = await state()

// 2) 收起
await p.click('.actions .icon-btn:last-child')
await new Promise((r) => setTimeout(r, 700))
const hidden = await state()
const fabBox = await box('.fab')

// 3) hover 图标
await p.hover('.fab')
await new Promise((r) => setTimeout(r, 450))
const hovered = (await state()).fabOpacity
await p.mouse.move(10, 10)
await new Promise((r) => setTimeout(r, 450))
const rested = (await state()).fabOpacity

// 4) 点击图标展开（不应被拖动误触）
await p.click('.fab')
await new Promise((r) => setTimeout(r, 600))
const shown = await state()
const panelBox2 = await box('.panel')

// 5) 手动切季节
await p.select('.pick select', 'winter')
await new Promise((r) => setTimeout(r, 300))
const manualSeason = await state()

// 6) 重新加载：验证 hidden / 位置持久化
await p.evaluate(() => { window.__anemoi = null })
await p.evaluate(() => {
  const raw = JSON.parse(localStorage.getItem('anemoi.config.v2'))
  raw.hidden = true
  localStorage.setItem('anemoi.config.v2', JSON.stringify(raw))
})
await p.reload({ waitUntil: 'load' })
await new Promise((r) => setTimeout(r, 1200))
const afterReload = await state()
const fabBox2 = await box('.fab')

console.log(JSON.stringify({
  initial,
  panelBox0,
  panelBox1,
  afterDragPos: afterDrag.stored?.panelPos,
  hidden,
  fabBox,
  viewport: { w: 1440, h: 810 },
  fabExpected: { rightEdgeX: 1440 - fabBox.w - 12, y: Math.round(810 * 0.8 - fabBox.h / 2) },
  hoverOpacity: hovered,
  restOpacity: rested,
  shownAgain: { panelDisplay: shown.panelDisplay, fabDisplay: shown.fabDisplay, pos: shown.stored?.panelPos, panelBox2 },
  manualSeason,
  afterReload,
  fabBox2,
  errs,
}, null, 1))
await b.close()
