# anemoi · ASCII 四季波纹麦田壁纸

一片会呼吸的 ASCII 麦田：四季 × 五光位，风从字符之间穿过。

![四季 × 五光位](docs/preview.webp)

## 特性

- 四季（春 / 夏 / 秋 / 冬）× 五光位（清晨 / 午后 / 晚霞 / 落日 / 星夜）
- 季节与光影都支持「自动」：光影按真实时间连续渐变（不是几挡硬切），换月自动换季
- 光影另有「手动」：拖动时刻滑块在 24 小时里任意游走；自动 / 固定挡位下滑块只作刻度显示
- GPU 渲染：实例化麦田 + 顶点着色器风场，字符按草叶倾角从字形图集取用，主线程每帧 1–2 ms
- 点击产生涟漪、鼠标推挤麦浪；风力、波纹、密度可调
- 太阳 / 月亮按时段沿天空弧线移动，月相按真实日期变化；风车可单独开关
- 面板内置恢复默认设置
- 竖版极简面板，可拖动；收起后贴右边变成半透明图标，设置与位置自动保存
- 页面不可见或窗口失焦时自动暂停
- TypeScript 严格模式（Vue SFC 用 `lang="ts"`，渲染层为 `.ts` 模块）
- 产物是单个 HTML（Vue 与 three 全部内联），`file://` 双击即开，离线可用

## 开发

```bash
bun install
bun run dev        # http://localhost:5173
bun run typecheck  # vue-tsc 类型检查
bun run build      # 类型检查 + dist/index.html（单文件）+ dist/favicon.png
```

## 发布

推送 `main` 触发 GitHub Actions 构建并发布到 GitHub Pages：<https://canwdev.github.io/ascii-artworks/>

## 许可

MIT
