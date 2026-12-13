# AGENTS.md

给在这个仓库里工作的 AI / 协作者的最小上下文。只写现状与硬约束。

## 项目

单文件 ASCII 壁纸：Vite + Vue 3 + three.js + TypeScript，`bun run build`（先 `vue-tsc` 类型检查再打包）产出 `dist/index.html`（全部内联）+ `dist/favicon.png`。

## 命令

| 命令 | 作用 |
|---|---|
| `bun install` | 安装依赖 |
| `bun run dev` | 开发服务器（5173） |
| `bun run typecheck` | `vue-tsc --noEmit` 类型检查 |
| `bun run build` | 类型检查后产出 `dist/index.html`（单文件）+ `dist/favicon.png` |
| `bun run preview:shot` | 用本机 Chrome + ffmpeg 重新生成 `public/preview.gif`（WE 动图封面） |

默认帧率上限 30（`settings.fpsCap`）。**省电是固定行为，没有开关**：连续 5 分钟没有指针交互就把
帧率压到 5fps（此时改用 `setTimeout` 唤醒，不再跟垂直同步空转），一动即回到设置的帧率。
WebGL 上下文恒定带 `desynchronized: true`（直绘合成），也没有开关。
控制台 `__anemoi.setSpeed(N)` 可把时间轴加速（云的漂移、换季、日落几秒看完），
`__anemoi.idleAfter = 10` 可以在几秒内复现省电档，`__anemoiReset()` 恢复默认设置。

## 结构

- `src/render/engine.ts`：格子布局、uniform、帧循环、指针与涟漪、天体打光（曝光 / 柔光）
- `src/render/sky.ts` / `field.ts` / `sprites.ts`：三趟场景，都渲染到 `cols × rows` 的 cell RT（一格一像素）
- `src/render/ascii.ts`：全屏合成，从字形图集取像素（只做取图集 + 叠烟 / 灯 / 暗角 / 扫描线）
- `src/render/background.ts`：天色 + 天体柔光 + 云，渲到 1/2 分辨率的 RT、每 3 帧重画一次
- `src/render/budget.ts`：设备像素预算（`PIXEL_BUDGET`）与「自动」精度档的反算
- `src/render/atlas.ts`：字符 + 8 角度 × 4 档粗细笔画，按字号与 DPR 一次光栅化
- `src/render/entities.ts`：星、星座、鸟、天气、萤火、流星、风机的 CPU 侧逻辑
- `src/render/random.ts`：种子化随机（mulberry32 + 命名流）；一屏的样子由 `seed` 决定，`?seed=` 可复现
- `src/render/types.ts`：渲染层共享类型（格子布局、uniform 表、收集函数上下文）
- `src/render/framing.ts`：构图取景线（黄金分割：地平线、风机位置）
- `src/state/`：调色板（含 `RGB` / `Season` / `Palette` 等类型）、自动季节/光影、`useStorage` 设置
- `src/state/solar.ts`：日出 / 日落（日期 + 经纬度 + 时区本地算，含均时差与 −0.833° 折射修正）与「名义时刻 → 真实钟点」的换算；光位关键帧靠它把日出、日落钉在当天的真实时间上（默认位置在 `DEFAULT_PLACE`，只在网页面板「自动」光影下可改）
- `src/state/wallpaper.ts`：Wallpaper Engine 用户属性 → `settings` 的桥（不另存 localStorage）
- `public/project.json`：WE 项目描述 + 用户属性声明，原样进 `dist/`
- `src/components/`：控制面板与贴边图标

## 硬约束

1. **不要退回逐格 `fillText`**：ASCII 层必须是字形图集 + 全屏合成，否则主线程会重新被几千次文本绘制拖死。
2. **格子必须是整数设备像素**（`round(cellW * dpr)`），合成用 `texelFetch`；小数格宽会让字形发虚。
   逐像素噪声（云 / 天体柔光 / 天色）同样不能塞回合成层：那是每帧 × 每个设备像素的账，
   它们走 `background.ts` 的低分辨率 RT。
3. **单文件、无 CDN**：不引入运行时网络依赖，产物要能在 `file://` 下直接打开。唯一例外是 `public/favicon.png`——它以独立文件随产物输出（`dist/favicon.png`），不再内联成 data URI。
4. **设置只走 `settings`**：`anemoi.config.v2` 一个对象，由 `useStorage` 托管；不要另开 localStorage key。
   WE 的 `public/project.json` 只负责**声明**属性，取值一律经 `src/state/wallpaper.ts` 写进 `settings`。
5. **可见性由 `App.vue` 控制**：`useDocumentVisibility` + `useWindowFocus` → `engine.start()/stop()`；引擎内不要再加 `visibilitychange`。
   暂停时帧循环是**停掉的**（`frameStep` 会 `cancelHandles()`），所以任何「会让画面变一下」的入口
   都必须走 `_kick()`（人触发的：改设置 / 指针 / 暂停恢复）或 `_touch()`（内部慢变量：调色板、种子、尺寸）——
   否则暂停后改设置会没有反应。
6. **类型保持干净**：`strict` 全开，`bun run build` 先跑 `vue-tsc`；不要用 `any` / `@ts-ignore` 压错误。
7. **不要提交 `dist/`、`node_modules/`、截图**（已在 `.gitignore`）。
8. 文案用简体中文，UI 保持极简；新增控件优先复用面板与图标的现有样式。
9. **WE 属性表不再加设置项**：`public/project.json` 只留季节 / 光影 / 时刻 / 启用控制面板这几项，
   新的设置（经纬度、以后别的位置类参数）只进网页面板，`wallpaper.ts` 也不去接 WE 的同名属性。
   改动 WE 属性时也别插到已有 `value` 中间——老工程存的是取值，插进去会让订阅者的选择整体错位。
10. **`preview.gif` 必须 < 1 MB**：Steam 创意工坊的封面硬限制，超了会被静默丢弃（WE 只弹一句误导性的“Steam 遇到了请求限制”）。`bun run preview:shot` 自带体积预算（`--max-kb`，默认 960）会自动降级重编码，别绕过它手工塞大图。

## 提交与发布

除非用户明确要求，**不要自动 `git commit` / `git push`**。

推送到 `main` 会触发 `.github/workflows/deploy.yml`，用 bun 构建并发布到 GitHub Pages。
