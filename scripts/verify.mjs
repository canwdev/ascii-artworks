// 验证脚本：加载构建产物，收集着色器/控制台错误，量 120 帧的耗时，并截图。
import puppeteer from 'puppeteer-core'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const target = process.argv[2]
const outShot = process.argv[3] || 'shot.png'
const width = Number(process.argv[4] || 1600)
const height = Number(process.argv[5] || 900)

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: [
    '--headless=new',
    '--disable-gpu-sandbox',
    '--no-sandbox',
    `--window-size=${width},${height}`,
  ],
})

const page = await browser.newPage()
await page.setViewport({ width, height, deviceScaleFactor: 1 })

const logs = []
page.on('console', async (m) => {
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
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.stack))

await page.goto(pathToFileURL(path.resolve(target)).href, { waitUntil: 'load' })
await new Promise((r) => setTimeout(r, 1200))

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
  const gl = canvas && (canvas.getContext('webgl2') || null)
  return {
    median: frames[Math.floor(frames.length / 2)],
    p90: frames[Math.floor(frames.length * 0.9)],
    canvas: canvas ? `${canvas.width}x${canvas.height}` : 'none',
    webgl2: Boolean(gl),
    renderer: gl ? (() => {
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown'
    })() : 'n/a',
  }
})

await page.screenshot({ path: outShot })
console.log(JSON.stringify(stats, null, 2))
if (logs.length) console.log('--- console ---\n' + logs.slice(0, 40).join('\n'))
await browser.close()
