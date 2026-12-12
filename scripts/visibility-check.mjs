// 可见性自动暂停：模拟失焦 / 回到前台，检查 rAF 起停
import puppeteer from 'puppeteer-core'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const b = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: ['--headless=new', '--no-sandbox'],
})
const p = await b.newPage()
await p.setViewport({ width: 1280, height: 720 })
await p.goto(pathToFileURL(path.resolve('dist/index.html')).href, { waitUntil: 'load' })
await new Promise((r) => setTimeout(r, 900))

const read = () => p.evaluate(() => ({
  running: Boolean(window.__anemoi.rafId),
  time: +window.__anemoi.time.toFixed(2),
}))

const before = await read()

// 模拟窗口失焦
await p.evaluate(() => {
  window.__origHasFocus = document.hasFocus.bind(document)
  document.hasFocus = () => false
  window.dispatchEvent(new Event('blur'))
})
await new Promise((r) => setTimeout(r, 500))
const blurred = await read()
await new Promise((r) => setTimeout(r, 400))
const blurredLater = await read()

// 恢复焦点
await p.evaluate(() => {
  document.hasFocus = window.__origHasFocus
  window.dispatchEvent(new Event('focus'))
})
await new Promise((r) => setTimeout(r, 500))
const focused = await read()

// 模拟标签页切到后台（useDocumentVisibility 读 document.visibilityState）
const hiddenTab = await p.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
  document.dispatchEvent(new Event('visibilitychange'))
  return true
})
await new Promise((r) => setTimeout(r, 400))
const hiddenState = await read()

const visibleTab = await p.evaluate(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  document.dispatchEvent(new Event('visibilitychange'))
  return true
})
await new Promise((r) => setTimeout(r, 500))
const visibleState = await read()

console.log(JSON.stringify({
  before, blurred, blurredLater, focused, hiddenState, visibleState,
  timeFrozenWhileBlurred: Math.abs(blurredLater.time - blurred.time) < 0.05,
}, null, 1))
await b.close()
