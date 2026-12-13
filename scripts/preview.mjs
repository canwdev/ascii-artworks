// 生成 Wallpaper Engine / 商店列表用的动图封面：public/preview.gif。
// 用本机 Chrome（CDP，无第三方依赖）打开构建产物，把帧渲染固定成等间隔后逐帧截图，
// 再用 ffmpeg 合成调色板 GIF。默认取「秋 · 晚霞」。
//
//   bun run preview:shot                    # → public/preview.gif（640×640, 10fps, 2.4s）
//   bun run preview:shot --season winter --light night --width 480 --frames 24
//   bun run preview:shot --url http://localhost:5173/   # 有 dev server 就不用先 build
//
// 体积：Steam 创意工坊的预览图硬限制是 < 1 MB（超标会静默丢封面，WE 只弹一句含糊的
// "Steam 遇到了请求限制"）。所以合成完会按 --max-kb 预算自动降级重编码：
// 先用满色板，超了就逐级减色 → 关抖动 → 缩输出尺寸，直到落进预算为止。
// 预算全试完还超就直接抛错，绝不留下一个超限的 preview.gif 让人误发。
//   --max-kb 960    默认预算（KB，1024 进制）；传 0 关闭自动降级
//
// 需要 ffmpeg 在 PATH 上（不引 npm 依赖）。

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// 渲染尺寸 = 输出尺寸 × scale。scale 越大越清晰，但同样的列数摊到更多像素上、字就相对越小；
// 封面要字大，默认 1（1:1 渲染，最锐）。字号走面板「密度」滑块的 11~20，默认拉满 20（字最大）。
const OUT_W = 640
const OUT_H = 640

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0) return fallback
  const v = process.argv[i + 1]
  if (!v || v.startsWith('--')) return true
  return v
}

const season = String(arg('season', 'autumn'))
const light = String(arg('light', 'pinkdusk'))
const settle = Number(arg('settle', 5000))
const width = Number(arg('width', OUT_W))
const scale = Number(arg('scale', 1))
const density = Number(arg('density', 10))
const frames = Number(arg('frames', 24))
const fps = Number(arg('fps', 10))
const colors = Number(arg('colors', 256))
const dither = String(arg('dither', 'bayer'))
const bayerScale = Number(arg('bayer', 1))
const outArg = arg('out', null)

// 创意工坊预览图 < 1 MB 是硬限制，留点余量
const maxKb = Number(arg('max-kb', 960))
const BUDGET = Number.isFinite(maxKb) && maxKb > 0 ? Math.round(maxKb * 1024) : 0

const RENDER_W = Math.round(width * scale)
const RENDER_H = Math.round((width * OUT_H) / OUT_W * scale)
const originArg = arg('url', null)

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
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
      `--window-size=${RENDER_W},${RENDER_H}`,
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
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
      return
    }
    if (msg.method) for (const fn of listeners.get(msg.method) ?? []) fn(msg.params)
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
  const res = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text)
  return res.result.value
}

async function waitFor(cdp, expression, timeoutMs = 30000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await evaluate(cdp, expression).catch(() => false)) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`等待条件超时：${expression}`)
}

async function resolveOrigin() {
  if (originArg) return originArg
  try {
    const res = await fetch('http://localhost:5173/', { signal: AbortSignal.timeout(1200) })
    if (res.ok) return 'http://localhost:5173/'
  } catch {
    /* 没起 dev server，退回构建产物 */
  }
  const out = join(import.meta.dir, '..', 'dist', 'index.html')
  if (!existsSync(out)) throw new Error('没有 dist/index.html，先跑 bun run build')
  return 'file:///' + out.replace(/\\/g, '/')
}

const HIDE_UI = `
  (() => {
    const style = document.createElement('style')
    style.textContent = '.panel, .fab { display: none !important; }'
    document.head.appendChild(style)
    return true
  })()
`

function gifFilter({ width: w, colors: c, dither: d, bayerScale: bs }) {
  return (
    `[0:v]scale=${w}:-2:flags=lanczos,split[a][b];` +
    `[a]palettegen=max_colors=${c}:stats_mode=full[p];` +
    `[b][p]paletteuse=dither=${d}${d === 'bayer' ? `:bayer_scale=${bs}` : ''}`
  )
}

async function encodeGif(framesDir, file, cfg) {
  const proc = Bun.spawn(
    [
      'ffmpeg', '-hide_banner', '-loglevel', 'error', '-y',
      '-framerate', String(fps),
      '-i', join(framesDir, 'f%03d.png'),
      '-vf', gifFilter(cfg),
      '-loop', '0',
      file,
    ],
    { stdout: 'inherit', stderr: 'inherit' },
  )
  const code = await proc.exited
  if (code !== 0) throw new Error('ffmpeg 合成 GIF 失败（确认 ffmpeg 在 PATH 上）')
  return (await stat(file)).size
}

// 降级阶梯：先减色（几乎看不出），再关抖动（观感略平但压缩率高），最后才缩尺寸
function buildLadder(base) {
  const steps = []
  const colorSteps = [256, 224, 192, 160, 128, 112, 96, 80, 64, 48, 32]
    .filter((c) => c <= base.colors)
  if (!colorSteps.includes(base.colors)) colorSteps.unshift(base.colors)
  for (const c of colorSteps) steps.push({ ...base, colors: c })
  for (const c of [96, 64]) if (c < base.colors) steps.push({ ...base, colors: c, dither: 'none' })
  const widths = [0.9, 0.8, 0.7, 0.6]
    .map((s) => Math.round((base.width * s) / 2) * 2)
    .filter((w) => w < base.width)
  for (const w of widths) {
    for (const c of [Math.min(base.colors, 128), 96, 64]) steps.push({ ...base, colors: c, width: w })
    steps.push({ ...base, colors: 64, dither: 'none', width: w })
  }
  return steps
}

async function encodeWithBudget(framesDir, file, base) {
  const steps = BUDGET ? buildLadder(base) : [base]
  const tmp = `${file}.tmp.gif`
  let best = null
  for (let i = 0; i < steps.length; i++) {
    const cfg = steps[i]
    const bytes = await encodeGif(framesDir, tmp, cfg)
    if (!best || bytes < best.bytes) best = { bytes, cfg }
    if (BUDGET && bytes > BUDGET) {
      if (i + 1 < steps.length) {
        console.log(`   ${Math.round(bytes / 1024)} KB 超预算，降到 ${steps[i + 1].colors} 色 / ${steps[i + 1].width}px …`)
      }
      continue
    }
    await rename(tmp, file)
    return { bytes, cfg, attempts: i + 1 }
  }
  await rm(tmp, { force: true })
  throw new Error(
    `GIF 压不到 ${Math.round(BUDGET / 1024)} KB 以内（最小 ${Math.round(best.bytes / 1024)} KB）。` +
      `减 --frames / --fps / --width，或放宽 --max-kb（但创意工坊上限是 1 MB）。`,
  )
}

async function main() {
  const origin = await resolveOrigin()
  const profile = await mkdtemp(join(tmpdir(), 'ascii-preview-chrome-'))
  const framesDir = await mkdtemp(join(tmpdir(), 'ascii-preview-frames-'))
  const { proc, port } = await launchChrome(profile)
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })
    const { webSocketDebuggerUrl } = await res.json()
    const cdp = await connect(webSocketDebuggerUrl)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: RENDER_W,
      height: RENDER_H,
      deviceScaleFactor: 1,
      mobile: false,
    })
    const loaded = cdp.once('Page.loadEventFired')
    await cdp.send('Page.navigate', { url: origin })
    await loaded

    await waitFor(cdp, 'Boolean(window.__anemoi)')
    await evaluate(cdp, HIDE_UI)
    // 光影 / 季节切换带缓动，等它走完再定格
    await evaluate(
      cdp,
      `(() => {
        const e = window.__anemoi
        e.setSeason(${JSON.stringify(season)})
        e.setLightMode(${JSON.stringify(light)})
        // 光位落在当天的真实日出 / 日落上：直接落位，别把缓动拍进封面
        e.updateLighting(0)
        e.hour = e._targetHour
        e.setDensity(${density})
        return true
      })()`,
    )
    await new Promise((r) => setTimeout(r, settle))

    // 停掉 rAF，自己按固定步长推帧：GIF 的节奏才和帧率无关，也便于随时改时长
    const step = 1 / fps
    await evaluate(cdp, '(() => { window.__anemoi.stop(); return true })()')
    for (let i = 0; i < frames; i++) {
      await evaluate(cdp, `(() => { window.__anemoi.tick(${step}); return true })()`)
      // 等一帧合成完再截，拿到的才是刚画完的那张
      await new Promise((r) => setTimeout(r, 60))
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
      await writeFile(join(framesDir, `f${String(i).padStart(3, '0')}.png`), Buffer.from(shot.data, 'base64'))
    }
    cdp.close()

    const file = outArg ? String(outArg) : join(import.meta.dir, '..', 'public', 'preview.gif')
    await mkdir(dirname(file), { recursive: true })
    const { bytes, cfg, attempts } = await encodeWithBudget(framesDir, file, {
      width,
      colors,
      dither,
      bayerScale,
    })
    const kb = Math.round(bytes / 1024)
    const fit = BUDGET ? `≤ ${Math.round(BUDGET / 1024)} KB 预算, ${attempts} 次尝试` : '未设预算'
    console.log(`→ ${file}  (${cfg.width}px, ${frames} 帧 @ ${fps}fps, 字号 ${density}, ${kb} KB, ${cfg.colors} 色, ${fit}, ${season} · ${light})`)
    if (BUDGET && bytes > 1024 * 1024) console.warn('⚠ 仍然超过 1 MB，创意工坊会拒绝这张封面')
  } finally {
    proc.kill()
    await rm(profile, { recursive: true, force: true }).catch(() => {})
    await rm(framesDir, { recursive: true, force: true }).catch(() => {})
  }
}

await main()
