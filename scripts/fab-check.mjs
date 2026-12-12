// 贴边图标：拖拽吸附到最近边 + 持久化 + 点击展开（拖动不应触发展开）
import puppeteer from 'puppeteer-core'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const b = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: ['--headless=new', '--no-sandbox'],
})
const p = await b.newPage()
await p.setViewport({ width: 1280, height: 800 })
await p.goto(pathToFileURL(path.resolve('dist/index.html')).href, { waitUntil: 'load' })
await new Promise((r) => setTimeout(r, 1000))

const state = () => p.evaluate(() => {
  const fab = document.querySelector('.fab')
  const r = fab.getBoundingClientRect()
  return {
    rect: { x: Math.round(r.x), y: Math.round(r.y) },
    stored: JSON.parse(localStorage.getItem('anemoi.config.v2') || '{}'),
    hidden: getComputedStyle(document.querySelector('.panel')).display === 'none',
  }
})

// 收起 → 贴右边
await p.click('.actions .icon-btn:last-child')
await new Promise((r) => setTimeout(r, 600))
const anchored = await state()

// 拖到左半边 → 松手应吸附到左边
const box = await p.$eval('.fab', (el) => { const r = el.getBoundingClientRect(); return { x: r.x + 17, y: r.y + 17 } })
await p.mouse.move(box.x, box.y)
await p.mouse.down()
await p.mouse.move(300, 300, { steps: 14 })
await p.mouse.up()
await new Promise((r) => setTimeout(r, 500))
const snapped = await state()

// 拖动后点击不应展开面板；单独点击应展开
await p.mouse.click(640, 480)
await new Promise((r) => setTimeout(r, 400))
const stillHidden = (await state()).hidden
await p.click('.fab')
await new Promise((r) => setTimeout(r, 500))
const shown = await state()

console.log(JSON.stringify({
  anchored,
  snapped,
  stillHiddenAfterDragClick: stillHidden,
  shownAfterClick: { hidden: shown.hidden, panelRect: shown.stored.panelPos },
}, null, 1))
await b.close()
