// 演示截图：面板展开（秋·晚霞）/ 收起后的贴边图标
import puppeteer from 'puppeteer-core'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const b = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: ['--headless=new', '--no-sandbox'],
})
const p = await b.newPage()
await p.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })

const seed = {
  season: 'autumn',
  light: 'pinkdusk',
  windSpeed: 1,
  waveAmp: 1.1,
  fontSize: 14,
  paused: false,
  hidden: false,
  panelPos: null,
  fabPos: null,
}
await p.evaluateOnNewDocument((cfg) => {
  localStorage.setItem('anemoi.config.v2', JSON.stringify(cfg))
}, seed)

await p.goto(pathToFileURL(path.resolve('dist/index.html')).href, { waitUntil: 'load' })
await new Promise((r) => setTimeout(r, 1600))
await p.screenshot({ path: 'shot-panel-open.png' })

await p.click('.actions .icon-btn:last-child')
await new Promise((r) => setTimeout(r, 1200))
await p.screenshot({ path: 'shot-panel-hidden.png' })

console.log('ok')
await b.close()
