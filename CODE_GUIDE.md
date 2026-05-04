# 代码阅读指南

## 演示建议

推荐展示流程：

1. 通过贝塞尔曲线模式点击多个锚点，展示系统自动生成平滑曲线。
2. 拖动锚点和控制柄，展示曲线实时编辑。
3. 打开镜像手柄，展示中间节点两侧控制柄等长反向以及曲线连续性的改善。
4. 打开曲率热力图，并切换绝对 / 相对曲率标尺。
5. 调整采样密度，说明曲线可以通过离散采样进行数值分析。
6. 拖动探针 `t`，展示切线、法线和局部曲率。
7. 展示 De Casteljau 构造层，说明贝塞尔曲线点的递归线性插值生成过程。
8. 导出 SVG，说明结果可以作为矢量图继续使用。


这份文档面向不熟悉 JavaScript / React 的读者，帮助你按顺序理解 Curve Maker 的代码结构和数据流。正式课程提交说明请看 `README.md`。

## 阅读顺序

### 1. 先看 `src/types.ts`

这里定义了项目最核心的数据结构。

- `Point`：二维点，包含 `x`、`y` 和用于定位的 `id`。
- `PathNode`：用户点下的锚点，以及它两侧的贝塞尔控制柄。
- `CurvePath`：整条曲线，包括所有节点、颜色、线宽、是否闭合。
- `Selection`：当前选中的是锚点、入控制柄、出控制柄，还是没有选中。

理解这几个类型后，再看其他文件会轻松很多。

### 2. 再看 `src/curve.ts` 的前半部分

这一部分主要是计算几何函数。

重点看：

- `pathToD`：把曲线数据转换成 SVG 能绘制的 `d` 字符串。
- `getCurveSegments`：把节点拆成直线段或三次贝塞尔段。
- `evaluateSegment`：根据参数 `t` 求曲线上的点。
- `segmentDerivative`：求一阶导数，也就是切线方向。
- `segmentSecondDerivative`：求二阶导数，用于曲率。
- `segmentCurvature`：计算曲率。
- `deCasteljauLevels`：计算 De Casteljau 构造层级。

你可以先不用完全理解 React，只要把这里当成普通数学函数即可。

### 3. 然后看 `src/curve.ts` 的后半部分

这一部分和“点下去后自动生成平滑曲线”有关。

重点看：

- `smoothCurveNodes`：根据相邻锚点自动生成控制柄。
- `addNode`：点击画布时新增一个节点，并重新平滑。
- `moveNodeAnchor`：拖动锚点时，让锚点和控制柄一起平移。
- `updateNode`：替换某一个节点。
- `removeNode`：删除某一个节点。

项目里“用户只点锚点，系统自动产生平滑曲线”的核心就在这里。

### 4. 最后看 `src/App.tsx`

这个文件是界面和交互入口。它比较长，但可以分块看。

建议顺序：

- `EditorState` / `AnalysisState`：编辑状态和分析显示状态。
- `editorReducer`：撤销、重做、清空、切换工具等编辑命令。
- `updateDraggedPath`：拖动锚点或控制柄时如何更新曲线。
- `handleCanvasPointerDown`：点击画布新增点。
- `startDrag` / `handlePointerMove` / `finishDrag`：完整拖拽流程。
- SVG 内部几段 `{analysis.show... && (...)}`：每一个都是一层可视化叠加层。

可以把 React 先理解成一句话：

> 数据变了，界面就重新根据数据画一遍。

这个项目里最重要的数据流是：

```text
用户点击/拖拽
  -> 更新 CurvePath 数据
  -> curve.ts 计算 SVG path、采样点、曲率、探针、De Casteljau
  -> App.tsx 把这些结果画成 SVG 图层
```

### 5. 最后看 `src/curve.test.ts`

测试文件可以帮助你确认函数的输入和输出。

例如：

- 给 `pathToD` 一组节点，检查它输出的 SVG 路径字符串。
- 给 `addNode` 几个点，检查它是否生成初始弧线和平滑多段曲线。

## 文件分工

- `src/main.tsx`：React 应用入口，把 `App` 挂到网页上。
- `src/App.tsx`：主界面、状态、交互、SVG 图层。
- `src/curve.ts`：所有几何计算和路径处理。
- `src/types.ts`：核心类型。
- `src/styles.css`：全局样式和 Tailwind 引入。
- `src/curve.test.ts`：单元测试。

## 读代码时的几个关键词

- `type`：TypeScript 类型定义，可以理解为数据结构说明。
- `useState`：React 里的状态变量。
- `useReducer`：适合复杂状态的更新方式，这里用于编辑器命令。
- `useMemo`：缓存计算结果，避免重复计算。
- `dispatch`：发送一个编辑命令，比如撤销、清空、切换工具。
- `PointerEvent`：鼠标或触控事件。
- `SVG path d`：SVG 用来描述路径形状的字符串。

## 推荐理解路径

如果时间有限，优先理解这条主线：

```text
PathNode
  -> CurvePath
  -> pathToD
  -> SVG path
```

然后再理解高级分析功能：

```text
CurvePath
  -> getCurveSegments
  -> sampleCurve
  -> 曲率热力图 / 采样点 / 切线法线 / De Casteljau
```

