# AGENTS.md

给在这个仓库里工作的 AI / 协作者的最小上下文。只写现状与硬约束。

## 项目

单文件 ASCII 壁纸：Vite + Vue 3 + three.js，`bun run build` 产出 `dist/index.html`（全部内联）。
`legacy/anemoi.html` 是重构前的 Canvas2D 原版，只作视觉与性能对照，不要改。

## 命令

| 命令 | 作用 |
|---|---|
| `bun install` | 安装依赖 |
| `bun run dev` | 开发服务器（5173） |
| `bun run build` | 产出单文件 `dist/index.html` |
| `bun run verify` | 无头冒烟：控制台报错 + 帧间隔 |
| `bun run ui` | 面板 / 拖拽 / 收起 / 持久化回归 |
| `bun run perf` | 与原版对比帧率 |

无头脚本默认调用 `C:/Program Files/Google/Chrome/Application/chrome.exe`，可用 `CHROME_PATH` 覆盖。

## 结构

- `src/render/engine.js`：格子布局、uniform、帧循环、指针与涟漪
- `src/render/sky.js` / `field.js` / `sprites.js`：三趟场景，都渲染到 `cols × rows` 的 cell RT（一格一像素）
- `src/render/ascii.js`：全屏合成，从字形图集取像素
- `src/render/atlas.js`：字符 + 8 角度 × 4 档粗细笔画，按字号与 DPR 一次光栅化
- `src/render/entities.js`：星、星座、鸟、天气、萤火、风机的 CPU 侧逻辑
- `src/state/`：调色板、自动季节/光影、`useStorage` 设置
- `src/components/`：控制面板与贴边图标

## 硬约束

1. **不要退回逐格 `fillText`**：ASCII 层必须是字形图集 + 全屏合成，否则主线程会重新被几千次文本绘制拖死。
2. **格子必须是整数设备像素**（`round(cellW * dpr)`），合成用 `texelFetch`；小数格宽会让字形发虚。
3. **单文件、无 CDN**：不引入运行时网络依赖，产物要能在 `file://` 下直接打开。
4. **设置只走 `settings`**：`anemoi.config.v2` 一个对象，由 `useStorage` 托管；不要另开 localStorage key。
5. **可见性由 `App.vue` 控制**：`useDocumentVisibility` + `useWindowFocus` → `engine.start()/stop()`；引擎内不要再加 `visibilitychange`。
6. **不要提交 `dist/`、`node_modules/`、截图**（已在 `.gitignore`）。
7. 文案用简体中文，UI 保持极简；新增控件优先复用面板与图标的现有样式。

## 提交与发布

除非用户明确要求，**不要自动 `git commit` / `git push`**。

推送到 `main` 会触发 `.github/workflows/deploy.yml`，用 bun 构建并发布到 GitHub Pages。
