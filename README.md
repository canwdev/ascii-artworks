# anemoi · 一片会呼吸的 ASCII 麦田

一片会呼吸的 ASCII 麦田：四季 × 光影，风从字符之间穿过。光影按真实时间连续渐变，自动换季。灵感来自 Key 社视觉小说 anemoi。

![四季 × 光影](docs/preview.webp)

## 特性

- 四季（春 / 夏 / 秋 / 冬）× 六光位（日出 / 清晨 / 午后 / 晚霞 / 落日 / 星夜）：日出、日落、晚霞都按当天的真实时刻落点
  （含均时差与大气折射，面板里填经纬度即可对准本地；默认广东）
- 季节与光影都支持「自动」：光影按真实时间连续渐变（不是几挡硬切），换月自动换季
- 光影另有「手动」：拖动时刻滑块在 24 小时里任意游走；自动 / 固定挡位下滑块只作刻度显示
- GPU 渲染：实例化麦田 + 顶点着色器风场，字符按草叶倾角从字形图集取用，主线程每帧 1–2 ms
- 省电（没有开关，常开）：默认 30fps、天色 / 云在 1/2 分辨率上按 1/3 帧率重画、绘制缓冲有设备像素预算；
  连续 5 分钟没人碰过画面就降到 5fps 并用定时器唤醒（不再跟垂直同步空转），一动鼠标立刻恢复；
  WebGL 上下文用 `desynchronized` 直绘合成
- 点击产生一串随机水纹（环数 / 带宽 / 椭圆度 / 破碎角度都不同）、鼠标推挤麦浪；没有交互时田里也会自己起波纹
- 低频随机事件：夜里偶尔一颗流星（点天空直接造一颗）、白天偶尔一群鸟飞过
- 太阳 / 月亮按时段沿天空弧线移动，月相按真实日期变化；风车可单独开关
- 每次打开都是新的一屏：云型、远山、星座、草簇纹路、鸟群编队都从种子重新长出来；
  面板上的骰子按钮可当场重新洗牌，`?seed=42` 可复现同一屏
- 面板内置恢复默认设置
- 竖版极简面板，可拖动；收起后贴右边变成半透明图标，设置与位置自动保存
- 页面不可见或窗口失焦时自动暂停
- 可直接发布为 Wallpaper Engine 网页壁纸：`dist/` 自带 `project.json` / `preview.jpg`；WE「属性」面板只放季节 / 光影 / 时刻 / 面板开关，
  经纬度这类位置项只在网页面板里调（光影选「自动」时出现）
- TypeScript 严格模式（Vue SFC 用 `lang="ts"`，渲染层为 `.ts` 模块）
- 产物是单个 HTML（Vue 与 three 全部内联），`file://` 双击即开，离线可用

## 开发

```bash
bun install
bun run dev          # http://localhost:5173
bun run typecheck    # vue-tsc 类型检查
bun run build        # 类型检查 + dist/index.html（单文件）+ favicon / preview / project.json
bun run preview:shot # 用本机 Chrome 重新生成 public/preview.gif（动图封面，需要 ffmpeg）
bun run shots        # 四季 × 光位联系表
```

`public/` 里的东西会原样进 `dist/`，其中 `project.json` 是 Wallpaper Engine 的项目描述 + 用户属性声明，
`preview.gif` 是 WE 列表页的动图封面（**必须 < 1 MB**，否则创意工坊会静默丢掉它；
`preview:shot` 自带预算，超了会自动减色 / 关抖动 / 缩尺寸重编码）。

## Wallpaper Engine

`dist/` 整个目录直接就是一个 WE 项目（`type: web`，入口 `index.html`），
拷进 `wallpaper_engine/projects/myprojects/<名字>/` 即可。

WE 的「属性」面板通过 `src/state/wallpaper.ts` 写进 `settings`，和浏览器版共用同一条数据通路。
WE 属性只保留 4 项，其余设置仍在壁纸内的控制面板里调：

| 属性 | 说明 |
|---|---|
| 季节 / 光影 / 时刻 | 对应面板上的季节、光影与时刻滑块 |
| 启用控制面板 | 默认开。只控制面板与贴边齿轮存不存在，**不会自动弹出面板** |

HUD 的可见性在网页版和 WE 里是同一套逻辑（`settings.hudEnabled` + `settings.hidden`）：
启用时**默认只显示贴边齿轮**，点齿轮展开面板，点 X 收回齿轮；
「启用控制面板」关掉则两者都不存在，壁纸只剩画面。

## 发布

推送 `main` 触发 GitHub Actions 构建并发布到 GitHub Pages：<https://canwdev.github.io/ascii-artworks/>

## 许可

MIT
