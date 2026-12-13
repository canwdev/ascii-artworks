// 截图工具：用本机 Chrome（CDP，无第三方依赖）把 4 季 × 5 光位画成一张联系表，
// 方便肉眼比对配色。默认隐藏设置面板 / 贴边按钮，并把字号调小以提高字符密度。
//
//   bun run shots                     # 自动：优先用 5173 上的 dev server，否则构建 dist 走 file://
//   bun run shots --density 9 --width 900 --height 506
//
// 产物写到系统临时目录（不进仓库）：<tmp>/ascii-artworks-shots/sheet.png

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SEASONS = ['spring', 'summer', 'autumn', 'winter']
const LIGHTS = ['sunrise', 'noon', 'midday', 'pinkdusk', 'sunset', 'night']
const LABELS = {
  spring: '春',
  summer: '夏',
  autumn: '秋',
  winter: '冬',
  sunrise: '日出',
  noon: '清晨',
  midday: '午后',
  pinkdusk: '晚霞',
  sunset: '落日',
  night: '星夜',
}

/* ---------------- 命令行参数 ---------------- */

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0) return fallback
  const v = process.argv[i + 1]
  if (!v || v.startsWith('--')) return true
  return v
}

const width = Number(arg('width', 768))
const height = Number(arg('height', Math.round((width * 432) / 768)))
const density = Number(arg('density', 9))
const settle = Number(arg('settle', 1800))
const originArg = arg('url', null)

/* ---------------- Chrome / CDP ---------------- */

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean)

function findChrome() {
  const hit = CHROME_CANDIDATES.find((p) => existsSync(p))
  if (!hit) throw new Error('找不到 Chrome / Edge，可设置 CHROME_PATH 指定可执行文件')
  return hit
}

async function launchChrome(profile) {
  const proc = Bun.spawn(
    [
      findChrome(),
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      // 无 GPU 的机器靠 SwiftShader 也能跑 WebGL
      '--enable-unsafe-swiftshader',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--hide-scrollbars',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--allow-file-access-from-files',
      'about:blank',
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  )

  // Chrome 把实际端口写进 profile 下的 DevToolsActivePort
  const portFile = join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 150; i++) {
    if (existsSync(portFile)) {
      const text = await readFile(portFile, 'utf8').catch(() => '')
      const port = Number(text.split('\n')[0])
      if (port > 0) return { proc, port }
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  proc.kill()
  throw new Error('Chrome 没能在 15s 内打开调试端口')
}

async function openTarget(port, url) {
  const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURI(url)}`, { method: 'PUT' })
  const info = await res.json()
  return info.webSocketDebuggerUrl
}

/** 极简 CDP 客户端：够用的命令/事件收发 */
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', () => reject(new Error(`连接 ${wsUrl} 失败`)), { once: true })
  })

  let nextId = 1
  const pending = new Map()
  const listeners = new Map()

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '')
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data ?? '')})`))
      else resolve(msg.result)
      return
    }
    if (msg.method) {
      const hits = listeners.get(msg.method)
      if (hits) for (const fn of hits) fn(msg.params)
    }
  })

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })

  const once = (method, timeoutMs = 20000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} 超时`)), timeoutMs)
      const fn = (params) => {
        clearTimeout(timer)
        listeners.get(method)?.delete(fn)
        resolve(params)
      }
      if (!listeners.has(method)) listeners.set(method, new Set())
      listeners.get(method).add(fn)
    })

  return { send, once, close: () => ws.close() }
}

async function evaluate(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text)
  }
  return res.result.value
}

async function waitFor(cdp, expression, timeoutMs = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await evaluate(cdp, expression).catch(() => false)) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`等待条件超时：${expression}`)
}

async function openPage(port, url) {
  const wsUrl = await openTarget(port, 'about:blank')
  const cdp = await connect(wsUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  })
  const loaded = cdp.once('Page.loadEventFired')
  await cdp.send('Page.navigate', { url })
  await loaded
  return cdp
}

/* ---------------- 起服务 / 找入口 ---------------- */

async function resolveOrigin() {
  if (originArg) return originArg
  try {
    const res = await fetch('http://localhost:5173/', { signal: AbortSignal.timeout(1200) })
    if (res.ok) return 'http://localhost:5173/'
  } catch {
    /* 没起 dev server，退回构建产物 */
  }
  console.log('→ 没发现 dev server，构建 dist/index.html …')
  const build = Bun.spawn(['bun', 'run', 'build'], { stdout: 'ignore', stderr: 'inherit' })
  const code = await build.exited
  if (code !== 0) throw new Error('构建失败')
  return 'file:///' + join(import.meta.dir, '..', 'dist', 'index.html').replace(/\\/g, '/')
}

/* ---------------- 主流程 ---------------- */

const HIDE_UI = `
  (() => {
    const style = document.createElement('style')
    style.textContent = '.panel, .fab { display: none !important; }'
    document.head.appendChild(style)
    return true
  })()
`

async function main() {
  const origin = await resolveOrigin()
  const outDir = join(tmpdir(), 'ascii-artworks-shots')
  await mkdir(outDir, { recursive: true })
  const profile = await mkdtemp(join(tmpdir(), 'ascii-shots-chrome-'))
  const { proc, port } = await launchChrome(profile)

  try {
    const cdp = await openPage(port, origin)
    await waitFor(cdp, 'Boolean(window.__anemoi)')
    await evaluate(cdp, HIDE_UI)
    await evaluate(cdp, `window.__anemoi.setDensity(${density})`)
    await new Promise((r) => setTimeout(r, 400))

    const shots = []
    for (const season of SEASONS) {
      for (const light of LIGHTS) {
        await evaluate(
          cdp,
          `(() => {
            const e = window.__anemoi
            e.setSeason(${JSON.stringify(season)})
            e.setLightMode(${JSON.stringify(light)})
            // 光位的落点由当天的日出日落算出来，直接落位，别等时刻缓动爬过去
            e.updateLighting(0)
            e.hour = e._targetHour
            return true
          })()`,
        )
        // 换景有过渡，等它跑完再截
        await new Promise((r) => setTimeout(r, settle))
        const res = await cdp.send('Page.captureScreenshot', { format: 'png' })
        const file = join(outDir, `${season}-${light}.png`)
        const buf = Buffer.from(res.data, 'base64')
        await writeFile(file, buf)
        shots.push({ season, light, data: res.data })
        console.log(`  ${season}-${light} → ${file}`)
      }
    }
    cdp.close()

    // 联系表：在第二张页面里把 20 张图排成 5×4，再截一次
    const cellW = Math.round(width / 2)
    const cellH = Math.round((height / 2) * 1)
    const sheetCdp = await openPage(port, 'about:blank')
    const cells = shots
      .map(
        ({ season, light, data }) => `
      <figure>
        <img src="data:image/png;base64,${data}" width="${cellW}" height="${cellH}" />
        <figcaption>${LABELS[season]} · ${LABELS[light]}</figcaption>
      </figure>`,
      )
      .join('')
    const html = `<!doctype html><meta charset="utf-8">
      <style>
        html,body { margin:0; background:#000; }
        .grid { display:grid; grid-template-columns: repeat(${LIGHTS.length}, ${cellW}px); }
        figure { position:relative; margin:0; }
        img { display:block; }
        figcaption {
          position:absolute; left:4px; top:3px; font:10px/1.2 ui-monospace, monospace;
          color:#fff; text-shadow:0 0 3px #000; opacity:.72;
        }
      </style>
      <div class="grid">${cells}</div>`
    await sheetCdp.send('Emulation.setDeviceMetricsOverride', {
      width: cellW * LIGHTS.length,
      height: cellH * SEASONS.length,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await sheetCdp.send('Page.setDocumentContent', {
      frameId: (await sheetCdp.send('Page.getFrameTree')).frameTree.frame.id,
      html,
    })
    await new Promise((r) => setTimeout(r, 500))
    const sheet = await sheetCdp.send('Page.captureScreenshot', { format: 'png' })
    const sheetFile = join(outDir, 'sheet.png')
    await writeFile(sheetFile, Buffer.from(sheet.data, 'base64'))
    sheetCdp.close()
    console.log(`\n联系表：${sheetFile}`)
  } finally {
    proc.kill()
    await rm(profile, { recursive: true, force: true }).catch(() => {})
  }
}

await main()
