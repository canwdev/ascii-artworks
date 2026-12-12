// UI 回归：面板布局（收起到右上角 / GitHub 图标）、拖拽、收起贴边、hover、resize 自适应、持久化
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
await new Promise((r) => setTimeout(r, 1100))

const rect = (sel) => p.$eval(sel, (el) => {
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
})
const stored = () => p.evaluate(() => JSON.parse(localStorage.getItem('anemoi.config.v2') || 'null'))
const panelDisplay = () => p.evaluate(() => getComputedStyle(document.querySelector('.panel')).display)
const fabDisplay = () => p.evaluate(() => getComputedStyle(document.querySelector('.fab')).display)

const layout = {
  panel: await rect('.panel'),
  corner: await rect('.corner'),
  github: await p.$eval('.actions a', (a) => ({
    href: a.getAttribute('href'),
    target: a.getAttribute('target'),
    rel: a.getAttribute('rel'),
    label: a.getAttribute('aria-label'),
  })),
  actionsChildren: await p.evaluate(() => document.querySelectorAll('.actions > *').length),
  headHeight: await p.$eval('.head', (el) => Math.round(el.getBoundingClientRect().height)),
}

// 拖动面板到右下角附近
const grip = await rect('.grip')
await p.mouse.move(grip.x + grip.w / 2, grip.y + grip.h / 2)
await p.mouse.down()
await p.mouse.move(1380, 760, { steps: 14 })
await p.mouse.up()
await new Promise((r) => setTimeout(r, 400))
const afterDrag = { rect: await rect('.panel'), pos: (await stored()).panelPos }

// resize 缩小：面板应被收回视口
await p.setViewport({ width: 900, height: 560 })
await new Promise((r) => setTimeout(r, 500))
const afterShrink = { rect: await rect('.panel'), pos: (await stored()).panelPos, viewport: { w: 900, h: 560 } }

// 收起（右上角按钮）→ 贴边图标
await p.click('.corner')
await new Promise((r) => setTimeout(r, 700))
const hidden = {
  panelDisplay: await panelDisplay(),
  fabDisplay: await fabDisplay(),
  fab: await rect('.fab'),
  fabPos: (await stored()).fabPos,
  hidden: (await stored()).hidden,
}

// resize 后图标重新吸附
await p.setViewport({ width: 1100, height: 700 })
await new Promise((r) => setTimeout(r, 600))
const afterResizeFab = { fab: await rect('.fab'), fabPos: (await stored()).fabPos }

// hover / 点击展开
await p.hover('.fab')
await new Promise((r) => setTimeout(r, 420))
const hoverOpacity = await p.$eval('.fab', (el) => getComputedStyle(el).opacity)
await p.click('.fab')
await new Promise((r) => setTimeout(r, 500))
const shown = {
  panelDisplay: await panelDisplay(),
  fabDisplay: await fabDisplay(),
  panelRect: await rect('.panel'),
  pos: (await stored()).panelPos,
}

// 刷新后持久化
await p.reload({ waitUntil: 'load' })
await new Promise((r) => setTimeout(r, 1100))
const reloaded = {
  panelDisplay: await panelDisplay(),
  fabDisplay: await fabDisplay(),
  pos: (await stored()).panelPos,
  fabPos: (await stored()).fabPos,
}

console.log(JSON.stringify({ layout, afterDrag, afterShrink, hidden, afterResizeFab, hoverOpacity, shown, reloaded, errs }, null, 1))
await b.close()
