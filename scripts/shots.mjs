// 多状态截图：默认 / 冬季星夜 / 点击涟漪
import puppeteer from 'puppeteer-core'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const target = process.argv[2] || 'dist/index.html'
const b = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: ['--headless=new', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
})
const p = await b.newPage()
await p.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })
const logs = []
p.on('console', async (m) => {
  const out = []
  for (const a of m.args()) {
    try { out.push(await a.evaluate((v) => (v instanceof Error ? v.stack : String(v)))) } catch { out.push('?') }
  }
  logs.push(`[${m.type()}] ${out.join(' ')}`)
})
await p.goto(pathToFileURL(path.resolve(target)).href, { waitUntil: 'load' })
await new Promise((r) => setTimeout(r, 1200))
await p.screenshot({ path: 'shot-default.png' })

// 切换到冬季 + 星夜
await p.evaluate(() => {
  const btns = [...document.querySelectorAll('.btn')]
  btns.find((b) => b.textContent.trim() === '冬')?.click()
  btns.find((b) => b.textContent.trim() === '星夜')?.click()
})
await new Promise((r) => setTimeout(r, 2600))
await p.screenshot({ path: 'shot-winter.png' })

// 切回秋季 + 落日，并在画面中央点一下产生涟漪
await p.evaluate(() => {
  const btns = [...document.querySelectorAll('.btn')]
  btns.find((b) => b.textContent.trim() === '秋')?.click()
  btns.find((b) => b.textContent.trim() === '落日')?.click()
})
await new Promise((r) => setTimeout(r, 2000))
await p.mouse.click(800, 620)
await new Promise((r) => setTimeout(r, 450))
await p.screenshot({ path: 'shot-ripple.png' })

console.log(logs.length ? logs.slice(0, 20).join('\n') : 'no console output')
await b.close()
