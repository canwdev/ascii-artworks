// 无头冒烟测试：控制台报错 + 帧间隔 + 渲染器信息（不产出截图）
import puppeteer from 'puppeteer-core'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const target = process.argv[2] || 'dist/index.html'
const width = Number(process.argv[3] || 1600)
const height = Number(process.argv[4] || 900)

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: ['--headless=new', '--no-sandbox'],
})

const page = await browser.newPage()
await page.setViewport({ width, height, deviceScaleFactor: 1 })

const logs = []
page.on('console', async (m) => {
  if (m.type() !== 'error') return
  const args = []
  for (const a of m.args()) {
    try {
      args.push(await a.evaluate((v) => (v instanceof Error ? v.stack || v.message : String(v))))
    } catch {
      args.push('?')
    }
  }
  logs.push(`[${m.type()}] ${args.join(' ') || m.text()}`)
})
page.on('pageerror', (e) => logs.push('[pageerror] ' + (e.stack || e.message)))

await page.goto(pathToFileURL(path.resolve(target)).href, { waitUntil: 'load' })
await new Promise((r) => setTimeout(r, 1400))

const stats = await page.evaluate(async () => {
  const frames = []
  await new Promise((resolve) => {
    let last = performance.now()
    let n = 0
    const step = (ts) => {
      frames.push(ts - last)
      last = ts
      if (++n < 90) requestAnimationFrame(step)
      else resolve()
    }
    requestAnimationFrame(step)
  })
  frames.sort((a, b) => a - b)
  const canvas = document.querySelector('canvas')
  const gl = canvas ? canvas.getContext('webgl2') : null
  return {
    medianFrameMs: +frames[Math.floor(frames.length / 2)].toFixed(2),
    p90FrameMs: +frames[Math.floor(frames.length * 0.9)].toFixed(2),
    canvas: canvas ? `${canvas.width}x${canvas.height}` : 'none',
    webgl2: Boolean(gl),
    grid: window.__anemoi ? window.__anemoi.grid : null,
    season: window.__anemoi ? window.__anemoi.seasonKey : null,
    light: window.__anemoi ? window.__anemoi.lightKey : null,
    running: window.__anemoi ? Boolean(window.__anemoi.rafId) : null,
  }
})

console.log(JSON.stringify(stats, null, 2))
if (logs.length) console.log('--- console ---\n' + logs.slice(0, 30).join('\n'))
await browser.close()
