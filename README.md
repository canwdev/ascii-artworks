# ascii-artworks · ASCII 四季波纹麦田壁纸（GPU 重构版）

原版是一个 1,350 行的单文件 Canvas2D 页面：每帧要提交约 **9,400 次 `fillText`**、**8,000 次 `shadowBlur` 状态切换**，4K 屏下涨到 **35,000 次**文本绘制，帧率直接跌到个位数。
这一版把整场搬进 three.js / WebGL2：风场在顶点着色器里算，字符从**字形图集**里查，整屏只做一次全屏合成 —— 视觉尽量对齐原版，主线程每帧开销从几十毫秒降到 1–2 毫秒。

原文件保留在 [`legacy/anemoi.html`](legacy/anemoi.html)，作为视觉与性能的对照基准。

```
bun install      # 安装依赖
bun run dev      # 开发服务器（默认 http://localhost:5173）
bun run build    # 产出单文件 dist/index.html（Vue + three 全部内联，双击即开）
```

## 渲染管线

每一帧只有三趟，而且**与屏幕分辨率解耦**：

| 趟 | 目标 | 内容 |
|---|---|---|
| ① 天空 | cell RT（`cols × rows`，一格一像素） | 8 色标竖直渐变、云、远山、扫描线底色，同时把「这格该用哪个字」写进 alpha |
| ② 麦田 + 风机 | 同上 | 每株小麦一个实例，风场在顶点着色器求值，叶片用可旋转笔画 |
| ③ 精灵 | 同上 | 星点、星座、飞鸟、雨雪落叶、萤火、风机，CPU 侧只有几百个格子，一帧一次实例化上传 |
| ④ ASCII 合成 | 画布（全屏，一次片元） | 查格子的颜色与字形 id，从图集精确取像素，叠渐变底色 + 暗角 + CRT 扫描线 |

关键点：**ASCII 的格子就是内容本身的粒度**，所以颜色/字形只需要按 `cols × rows` 渲染，一格一个片元。4K 屏只是最后那趟全屏合成多了几百万个片元，前面的工作量和 1080p 完全一样。

## 从 living-ascii 借来的四个做法

| 做法 | 在这版里对应 |
|---|---|
| 实例化草叶 + 顶点着色器风场 | `src/render/field.js`：一株一格，`windWave()` 在顶点里算噪声 + 双正弦 + 指针推挤 + 点击涟漪 |
| 按角度索引的笔画图集 | `src/render/atlas.js`：8 个角度 × 4 档粗细，外加原版用到的全部字符，一次光栅化后运行时零文本绘制 |
| 「每格平均色」配色解算 | `src/render/ascii.js`：字符压在渐变底色上，整格观感与原版的 `rgba` 叠色一致 |
| 全屏合成（gamma / 暗角 / 颗粒） | 同上：暗角与每 3px 一条的扫描线都在一次片元里做掉 |

因为内容本身就是字符网格，这一版**省掉了 living-ascii 的方向 pass**：不需要把草叶朝向降采样成角度缓冲，麦田着色器自己就知道每一格的 `bend`，可以当场选字形。

## 性能

同一台机器（Intel Iris Xe 核显）、同一个无头 Chrome、同样播 60 帧取中位数：

| 场景 | 原版 | 重构版 | 主线程每帧脚本耗时 |
|---|---|---|---|
| 1600×900 @1x | 49.8 fps | **60.7 fps** | 11.2 ms → **0.58 ms** |
| 1600×900 @2x | 41.8 fps | **60.2 fps** | 11.7 ms → **0.58 ms** |
| 3840×2160 @1x | 8.8 fps | **60.1 fps** | 99.5 ms → **2.07 ms** |

复跑：`bun scripts/perf.mjs legacy/anemoi.html dist/index.html`。
（用软件光栅 `--use-angle=swiftshader` 测时新版反而更慢，因为它是片元密集型；真实 GPU 上才有意义，这也是这次重构的前提。）

## 与原版有意不同的地方

- **笔画连续旋转**：原版麦秆只有 `|` `/` `\` 三档，这版按 `bend` 在 8 个角度里取笔画，草叶转向时字符是连续转的；直立株仍然用当季茎字符（`|` `l` `!` `;` `i` `:`），穗头仍然用当季 `heads`。
- **辉光换成一层粗笔画**：原版用 `shadowBlur` 给穗尖和叶片加柔光，这版在叶片下面先铺一层粗笔画当作光晕，只有一次实例化。
- **格子取整数设备像素**：`cellW × dpr` 四舍五入到整数，合成用 `texelFetch` 精确取点，所以文字是像素级锐利的（原版受 `measureText` 的小数宽度影响，字距会在半像素间抖动）。
- **粒子不透明叠加**：每个格子由一个元素写满（颜色已与底色预混），而不是原版那种「字符盖字符」的半透明叠字。视觉上更干净，代价是同一格里不会出现两层字符。

## 文件结构

```
index.html                 Vite 入口
src/main.js                createApp
src/App.vue                canvas + 自动模式解析 + 滑杆/暂停的引擎联动
src/components/HudPanel.vue   竖版可拖拽面板：季节 / 光影下拉、三条滑杆、暂停 / 收起
src/components/FabButton.vue  收起后的贴边图标：半透明、hover 显现、可拖拽吸附
src/state/palette.js       四季 × 五光位的调色板、渐变色标、1.5s 平滑过渡
src/state/auto.js          「自动」模式：按月选季节、按时段选光影
src/state/config.js        useStorage 单对象持久化（anemoi.config.v2，含旧版迁移）
src/render/engine.js       渲染器、格子布局、uniform、帧循环、指针与涟漪
src/render/glsl.js         共享 GLSL：噪声、风场、渐变
src/render/atlas.js        字形图集（字符 + 8×4 笔画）
src/render/sky.js          天空 / 云 / 远山
src/render/field.js        麦田（实例化 + 顶点风场）
src/render/sprites.js      精灵实例化层
src/render/ascii.js        ASCII 合成
src/render/entities.js     星、星座、鸟、天气、萤火、风机的CPU侧逻辑
scripts/verify.mjs         无头冒烟测试：控制台报错 + 帧间隔 + 渲染器
scripts/perf.mjs           原版/新版性能对照
scripts/ui-check.mjs       面板拖拽 / 收起 / hover / 持久化回归
scripts/fab-check.mjs      贴边图标的拖拽吸附与点击回归
.github/workflows/deploy.yml  推 main 后用 bun 构建并发布 GitHub Pages
```

`window.__anemoi` 暴露了引擎实例，方便在控制台里调参（`__anemoi.setSeason('winter')` 等）。

## 控制面板

竖版极简，按住顶部三个小点即可拖动，位置记在本地；收起后变成一个**无文案图标**：

- 收起时**自动贴右边缘、垂直中心落在屏幕高度 80%**（距底部 20%），仍然可拖，松手吸附到最近的左右边
- 平时半透明（0.55，带一点投影保证能看见），hover 变到完全不透明
- 季节 / 光影都是下拉，都带「自动」：
  - 季节按月份（3–5 春、6–8 夏、9–11 秋、12–2 冬）
  - 光影按时段（5–9 清晨、9–16 午后、16–19 晚霞、19–21 落日、21–5 星夜）
  - `useNow(30s)` 驱动，跨过整点 / 换月会自动切过去，带原来那 1.5s 渐变

所有设置（含面板与图标位置、收起状态）都在 `anemoi.config.v2` 这一个对象里，由 `useStorage` 托管；首次运行会把旧版 `ascii_wheat_wallpaper_config_v1` 的季节 / 光影 / 滑杆迁移过来。

切到后台标签页或窗口失焦时会自动暂停渲染（`useDocumentVisibility` + `useWindowFocus`，回到前台接着跑），合上笔记本 / 挂机不再空转。

## 视觉对齐

默认状态（秋 · 晚霞）与原版逐区域比过平均色，偏差在 5% 以内；画面结构（云带、山脊、风机位置、穗头密度、扫描线）沿用原版全部数值：

- 格子：`cellW = max(6, measureText('M') × 1.04)`、`cellH = max(10, fontSize × 1.18)`
- 地平线：`floor(rows × 0.37)`，麦浪边界每列按风场抖动 `1.45` 行
- 稀疏度 / 穗头判定 / 颜色混合 / 风场公式：与原版 `sampleWindField()`、`render()` 一一对应

MIT。


## 发布（GitHub Pages）

推 `main` 即自动构建并发布：`.github/workflows/deploy.yml` 用 `oven-sh/setup-bun` 装依赖、`bun run build` 出单文件、`actions/deploy-pages` 上传 `dist`。

- 站点：<https://canwdev.github.io/ascii-artworks/>
- 首次需要在仓库 Settings → Pages 把 Source 设为 **GitHub Actions**（或用 `gh api -X POST repos/{owner}/{repo}/pages -f build_type=workflow` 建站）
- 建站时 GitHub 会自动生成 `github-pages` 环境，并把**当时的默认分支**写进部署分支策略。若之后默认分支改成 `main`，需要在 Settings → Environments → github-pages 里补一条 `main`，否则 deploy 会报 `Branch "main" is not allowed to deploy`
- 也可以手动触发：Actions → Deploy to GitHub Pages → Run workflow
