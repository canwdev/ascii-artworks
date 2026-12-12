# anemoi · ASCII 四季波纹麦田壁纸

一片会呼吸的 ASCII 麦田：四季 × 五光位，风从字符之间穿过。

## 特性

- 四季（春 / 夏 / 秋 / 冬）× 五光位（清晨 / 午后 / 晚霞 / 落日 / 星夜）
- 季节与光影都支持「自动」：按当前月份和时段选择，跨整点、换月自动切换
- GPU 渲染：实例化麦田 + 顶点着色器风场，字符按草叶倾角从字形图集取用，主线程每帧 1–2 ms
- 点击产生涟漪、鼠标推挤麦浪；风力、波纹、密度可调
- 竖版极简面板，可拖动；收起后贴右边变成半透明图标，设置与位置自动保存
- 页面不可见或窗口失焦时自动暂停
- 产物是单个 HTML（Vue 与 three 全部内联），`file://` 双击即开，离线可用

## 开发

```bash
bun install
bun run dev      # http://localhost:5173
bun run build    # dist/index.html（单文件）
```

自检：

```bash
bun run verify   # 无头冒烟：控制台报错 + 帧间隔
bun run ui       # 面板 / 拖拽 / 收起 / 持久化回归
bun run perf     # 与 legacy/anemoi.html 对比帧率
```

## 发布

推送 `main` 触发 GitHub Actions 构建并发布到 GitHub Pages：<https://canwdev.github.io/ascii-artworks/>

## 许可

MIT
