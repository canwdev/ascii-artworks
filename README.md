# anemoi · 一片会呼吸的 ASCII 麦田

一片会呼吸的 ASCII 麦田：四季 × 光影，风从字符之间穿过。光影按真实时间连续渐变，自动换季。灵感来自 Key 社视觉小说 anemoi。

![四季 × 光影](docs/preview.webp)

## 特性

- 四季（春 / 夏 / 秋 / 冬）× 五光位（清晨 / 午后 / 晚霞 / 落日 / 星夜）
- 季节与光影都支持「自动」：光影按真实时间连续渐变（不是几挡硬切），换月自动换季
- 光影另有「手动」：拖动时刻滑块在 24 小时里任意游走；自动 / 固定挡位下滑块只作刻度显示
- GPU 渲染：实例化麦田 + 顶点着色器风场，字符按草叶倾角从字形图集取用，主线程每帧 1–2 ms
- 点击产生一串随机水纹（环数 / 带宽 / 椭圆度 / 破碎角度都不同）、鼠标推挤麦浪；没有交互时田里也会自己起波纹
- 低频随机事件：夜里偶尔一颗流星（点天空直接造一颗）、白天偶尔一群鸟飞过、风大时来一阵风
- 太阳 / 月亮按时段沿天空弧线移动，月相按真实日期变化；风车可单独开关
- 每次打开都是新的一屏：云型、远山、星座、草簇纹路、鸟群编队都从种子重新长出来；
  面板上的骰子按钮可当场重新洗牌，`?seed=42` 可复现同一屏
- 面板内置恢复默认设置
- 竖版极简面板，可拖动；收起后贴右边变成半透明图标，设置与位置自动保存
- 页面不可见或窗口失焦时自动暂停
- 可直接发布为 Wallpaper Engine 网页壁纸：`dist/` 自带 `project.json` / `preview.jpg`，WE「属性」面板可调全部参数
- TypeScript 严格模式（Vue SFC 用 `lang="ts"`，渲染层为 `.ts` 模块）
- 产物是单个 HTML（Vue 与 three 全部内联），`file://` 双击即开，离线可用

## 开发

```bash
bun install
bun run dev          # http://localhost:5173
bun run typecheck    # vue-tsc 类型检查
bun run build        # 类型检查 + dist/index.html（单文件）+ favicon / preview / project.json
bun run preview:shot # 用本机 Chrome 重新生成 public/preview.gif（动图封面，需要 ffmpeg）
bun run shots        # 四季 × 五光位联系表
```

`public/` 里的东西会原样进 `dist/`，其中 `project.json` 是 Wallpaper Engine 的项目描述 + 用户属性声明，
`preview.gif` 是 WE 列表页的动图封面。

## Wallpaper Engine

`dist/` 整个目录直接就是一个 WE 项目（`type: web`，入口 `index.html`），
拷进 `wallpaper_engine/projects/myprojects/<名字>/` 即可。

WE 的「属性」面板通过 `src/state/wallpaper.ts` 写进 `settings`，和浏览器版共用同一条数据通路：

| 属性 | 说明 |
|---|---|
| 季节 / 光影 / 时刻 | 对应面板上的季节、光影与时刻滑块 |
| 风力 / 波纹 / 密度 / 镜头畸变 | 同上 |
| 风车 / 太阳月亮 | 开关 |
| 帧率上限 | 不限 / 60 / 45 / 30 / 24。会吸附到刷新率的整数分之一，节奏才均匀 |
| 渲染精度 | 绘制缓冲的 DPR 上限 1.0 / 1.25 / 1.5 / 2.0。4K + 高缩放卡就调低 |
| 显示控制面板 | 默认关。关 = 面板与贴边齿轮都不可见；开 = 直接弹出面板 |

WE 里 HUD 默认整体隐藏（贴在桌面上的壁纸不需要 HUD），需要时在属性里勾上「显示控制面板」，
面板会直接展开；再点 X 收起就变成贴边齿轮，仍可拖回面板。

## 发布

推送 `main` 触发 GitHub Actions 构建并发布到 GitHub Pages：<https://canwdev.github.io/ascii-artworks/>

## 许可

MIT
