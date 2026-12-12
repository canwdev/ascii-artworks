// 性能对照：同一无头环境（SwiftShader 软件光栅）下比较原版与重构版
// 关注两件事：1) rAF 帧间隔；2) 主线程脚本/任务耗时（与 GPU 无关，能反映 CPU 侧开销）
import puppeteer from 'puppeteer-core'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const files = process.argv.slice(2)
const sizes = [
  [1600, 900, 1],
  [3840, 2160, 1],
  [1600, 900, 2],
]

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: ['--headless=new', '--no-sandbox'],
})

const rows = []
for (const [w, h, scale] of sizes) {
  for (const f of files) {
    const page = await browser.newPage()
    await page.setViewport({ width: w, height: h, deviceScaleFactor: scale })
    await page.goto(pathToFileURL(path.resolve(f)).href, { waitUntil: 'load' })
    await new Promise((r) => setTimeout(r, 1500))
    const client = await page.createCDPSession()
    await client.send('Performance.enable')
    const m0 = Object.fromEntries((await client.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
    const t0 = Date.now()
    const frames = await page.evaluate(async () => {
      const list = []
      await new Promise((res) => {
        let last = performance.now()
        let n = 0
        const step = (ts) => {
          list.push(ts - last)
          last = ts
          if (++n < 60) requestAnimationFrame(step)
          else res()
        }
        requestAnimationFrame(step)
      })
      return list
    })
    const wall = (Date.now() - t0) / 1000
    const m1 = Object.fromEntries((await client.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
    const d = (k) => +(m1[k] - m0[k]).toFixed(3)
    frames.sort((a, b) => a - b)
    rows.push({
      file: path.basename(f) + (f.includes('legacy') ? ' (原版)' : ' (重构)'),
      size: `${w}x${h}@${scale}x`,
      fps: +(frames.length / wall).toFixed(1),
      medianFrameMs: +frames[Math.floor(frames.length / 2)].toFixed(1),
      scriptMsPerFrame: +((d('ScriptDuration') * 1000) / frames.length).toFixed(2),
      taskMsPerFrame: +((d('TaskDuration') * 1000) / frames.length).toFixed(2),
      layoutCount: d('LayoutCount'),
    })
    await page.close()
  }
}
console.table(rows)
await browser.close()
