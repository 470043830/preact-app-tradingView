# Preact TradingView Charts Demo

基于 Preact、Vite、TypeScript 和 `lightweight-charts` 搭建的行情走势图示例项目。

## 功能

- 实时面积图：模拟行情实时刷新，每秒随机更新 5 到 8 次数据。
- 平滑自动推进：图表按时间连续向左移动，最新秒线保持在当前相对位置。
- 手动交互：支持鼠标滚轮缩放、左右拖动，并会同步最新实时线的位置。
- 显示开关：支持隐藏或显示 TradingView logo 与面积图蓝色阴影。
- 基础走势图示例：Line、Area、Baseline、Bar、Candlestick、Histogram。
- K 线主图指标切换：MA、BOLL、EMA、BBI。
- 副图指标切换：VOL、MACD、KDJ。

## 技术栈

- Preact 10
- Vite 7
- TypeScript 6
- lightweight-charts 5

## 本地运行

安装依赖：

```bash
npm install
```

启动开发服务：

```bash
npm run dev
```

默认访问地址：

```text
http://localhost:5173/
```

构建生产版本：

```bash
npm run build
```

本地预览生产构建：

```bash
npm run preview
```

## 项目结构

```text
src/
  App.tsx       # 图表组件、模拟数据、指标计算与示例页面
  index.tsx     # Preact 应用入口
  style.css     # 页面与图表覆盖层样式
```
