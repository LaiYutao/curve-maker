import {
  Activity,
  Axis3d,
  CircleDot,
  Download,
  Eye,
  EyeOff,
  FileX2,
  Grid3X3,
  MousePointer2,
  PenTool,
  RotateCcw,
  RotateCw,
  Sparkles,
  Trash2,
  Waypoints,
} from 'lucide-react';
import { PointerEvent, useMemo, useReducer, useRef, useState } from 'react';
import {
  addNode,
  approximateCurveLength,
  createInitialPath,
  deCasteljauLevels,
  evaluatePathAt,
  getCurveSegments,
  moveNodeAnchor,
  pathToD,
  removeNode,
  sampleCurve,
  serializeSvg,
  updateNode,
} from './curve';
import type { CubicSegment } from './curve';
import type { CurvePath, Point, Selection, ToolMode } from './types';

const CANVAS_WIDTH = 1400;
const CANVAS_HEIGHT = 900;
const CURVATURE_HEAT_CAP = 0.025;

// 编辑状态：真正影响路径内容和用户操作历史的状态都放这里。
type EditorState = {
  // 撤销栈：保存 present 之前的历史路径。
  past: CurvePath[];
  // 当前正在编辑的路径。
  present: CurvePath;
  // 重做栈：撤销后保存可恢复的路径。
  future: CurvePath[];
  // 当前选中的锚点或控制柄。
  selection: Selection;
  // 当前工具：选择、贝塞尔曲线、直线。
  mode: ToolMode;
  // 是否显示青色控制柄。
  showHandles: boolean;
  // 是否开启“镜像手柄”约束。
  mirrorHandles: boolean;
};

// 分析状态：只控制可视化叠加层，不改变曲线本身。
type AnalysisState = {
  // 是否显示曲线采样点。
  showSamples: boolean;
  // 是否显示曲率热力图。
  showCurvature: boolean;
  // 是否显示切线/法线探针。
  showProbe: boolean;
  // 是否显示 De Casteljau 算法辅助层。
  showCasteljau: boolean;
  // 曲率颜色映射使用绝对标尺还是相对标尺。
  curvatureScale: 'absolute' | 'relative';
  // 每段曲线采样多少个点。
  sampleDensity: number;
  // 探针在整条路径上的全局参数。
  probeT: number;
};

// reducer action 相当于“编辑器命令”，例如撤销、清空、切换工具。
type EditorAction =
  | { type: 'setMode'; mode: ToolMode }
  | { type: 'select'; selection: Selection }
  | { type: 'commitPath'; path: CurvePath; selection?: Selection }
  | { type: 'setStroke'; stroke: string }
  | { type: 'setStrokeWidth'; strokeWidth: number }
  | { type: 'toggleClosed' }
  | { type: 'toggleHandles' }
  | { type: 'toggleMirrorHandles' }
  | { type: 'clearCanvas' }
  | { type: 'deleteSelection' }
  | { type: 'undo' }
  | { type: 'redo' };

const initialState: EditorState = {
  // 初始没有历史。
  past: [],
  // 初始路径为空路径。
  present: createInitialPath(),
  // 初始没有可重做内容。
  future: [],
  // 初始没有选中任何对象。
  selection: null,
  // 默认进入贝塞尔曲线工具，方便用户直接开始描点。
  mode: 'curve',
  // 默认显示控制柄，方便理解和编辑曲线。
  showHandles: true,
  // 默认关闭镜像手柄，用户需要时主动打开。
  mirrorHandles: false,
};

// 所有会改变路径的操作都通过 commit 入历史栈，因此可以撤销/重做。
const commit = (state: EditorState, path: CurvePath, selection = state.selection): EditorState => ({
  // 保留 mode、showHandles、mirrorHandles 等未改动状态。
  ...state,
  // 当前路径进入 past，这样可以撤销回来。
  past: [...state.past, state.present],
  // 新路径成为当前路径。
  present: path,
  // 一旦产生新编辑，原来的 redo 分支失效。
  future: [],
  // 更新选中对象；默认保持原选中。
  selection,
});

// reducer 集中处理编辑器状态变化，避免状态更新散落在各个按钮里。
const editorReducer = (state: EditorState, action: EditorAction): EditorState => {
  switch (action.type) {
    case 'setMode':
      // 只切换工具，不改变路径。
      return { ...state, mode: action.mode };
    case 'select':
      // 选中控制对象；如果选中了对象，就自动切到选择模式。
      return { ...state, selection: action.selection, mode: action.selection ? 'select' : state.mode };
    case 'commitPath':
      // 提交一条新路径，并记录历史。
      return commit(state, action.path, action.selection);
    case 'setStroke':
      // 修改线条颜色也进入历史，方便撤销。
      return commit(state, { ...state.present, stroke: action.stroke });
    case 'setStrokeWidth':
      // 修改线宽也进入历史。
      return commit(state, { ...state.present, strokeWidth: action.strokeWidth });
    case 'toggleClosed':
      // 切换开放/闭合路径。
      return commit(state, { ...state.present, closed: !state.present.closed });
    case 'toggleHandles':
      // 显示/隐藏控制柄只是界面状态，不需要进入撤销历史。
      return { ...state, showHandles: !state.showHandles };
    case 'toggleMirrorHandles':
      // 镜像手柄是编辑约束开关，本身不改变现有路径。
      return { ...state, mirrorHandles: !state.mirrorHandles };
    case 'clearCanvas':
      // 空画板再次清空时，只取消选中，不产生历史。
      if (state.present.nodes.length === 0) {
        return { ...state, selection: null };
      }
      // 清空节点并取消闭合，但保留颜色和线宽。
      return commit(state, { ...state.present, nodes: [], closed: false }, null);
    case 'deleteSelection':
      // 目前只支持删除锚点，不删除单独控制柄。
      if (!state.selection || state.selection.type !== 'anchor') {
        return state;
      }
      // 删除选中的锚点，并清空选择。
      return commit(state, removeNode(state.present, state.selection.nodeId), null);
    case 'undo': {
      // previous 是撤销后要恢复的路径。
      const previous = state.past[state.past.length - 1];
      if (!previous) {
        return state;
      }
      return {
        ...state,
        // 移除最后一条 past。
        past: state.past.slice(0, -1),
        // previous 成为当前路径。
        present: previous,
        // 原 present 放入 future，供 redo 使用。
        future: [state.present, ...state.future],
        // 撤销后取消选中，避免选中 id 不存在。
        selection: null,
      };
    }
    case 'redo': {
      // next 是重做后要恢复的路径。
      const next = state.future[0];
      if (!next) {
        return state;
      }
      return {
        ...state,
        // 当前路径重新进入 past。
        past: [...state.past, state.present],
        // future 第一项成为当前路径。
        present: next,
        // 移除已经恢复的 future。
        future: state.future.slice(1),
        selection: null,
      };
    }
    default:
      return state;
  }
};

type DragState = {
  // 正在拖动的是哪个对象。
  selection: Exclude<Selection, null>;
  // 最近一次指针位置，目前主要用于记录拖拽过程。
  lastPoint: { x: number; y: number };
  // 拖拽开始时的路径，所有拖拽预览都基于这份路径计算。
  basePath: CurvePath;
};

// 浏览器鼠标坐标是屏幕坐标，这里转换成 SVG viewBox 内的画布坐标。
const getSvgPoint = (svg: SVGSVGElement, event: PointerEvent) => {
  // 创建 SVGPoint，方便使用 SVG 自带矩阵转换。
  const point = svg.createSVGPoint();
  // clientX/clientY 是浏览器窗口坐标。
  point.x = event.clientX;
  point.y = event.clientY;
  // getScreenCTM 是 SVG 到屏幕的变换矩阵；inverse 后可以反向映射回 SVG 坐标。
  const transformed = point.matrixTransform(svg.getScreenCTM()?.inverse());
  return { x: transformed.x, y: transformed.y };
};

// 顶部工具栏里的方形图标按钮。
const ToolButton = ({
  active,
  label,
  onClick,
  children,
}: {
  active?: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <button
    aria-label={label}
    title={label}
    type="button"
    onClick={onClick}
    className={`grid h-10 w-10 place-items-center rounded-md border transition ${
      active
        ? 'border-zinc-900 bg-zinc-900 text-white shadow-sm'
        : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400'
    }`}
  >
    {children}
  </button>
);

const modeLabel: Record<ToolMode, string> = {
  select: '选择',
  curve: '贝塞尔',
  line: '直线',
};

// SVG polyline 需要 "x1,y1 x2,y2 ..." 形式的字符串。
const joinPoints = (points: Point[]) => points.map((point) => `${point.x},${point.y}`).join(' ');

// 将曲率比例映射成热力图颜色：低曲率蓝色，中等绿色，高曲率红色。
const heatColor = (ratio: number) => {
  // 先把比例限制到 [0,1]，避免颜色映射越界。
  const clamped = Math.min(Math.max(ratio, 0), 1);
  if (clamped < 0.33) {
    return '#38bdf8';
  }
  if (clamped < 0.66) {
    return '#a3e635';
  }
  return '#fb7185';
};

// 右侧面板里的通用开关按钮。
const Toggle = ({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: () => void;
}) => (
  <button
    type="button"
    onClick={onChange}
    className={`flex h-9 items-center justify-between rounded-md border px-3 text-sm transition ${
      checked
        ? 'border-cyan-400/60 bg-cyan-400/15 text-cyan-100'
        : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
    }`}
  >
    <span>{label}</span>
    <span className={`h-2.5 w-2.5 rounded-full ${checked ? 'bg-cyan-300' : 'bg-slate-600'}`} />
  </button>
);

export function App() {
  // useReducer 管理编辑器主体状态，dispatch 用来发送编辑命令。
  const [state, dispatch] = useReducer(editorReducer, initialState);

  // useState 管理分析显示状态，因为这些状态不需要撤销/重做。
  const [analysis, setAnalysis] = useState<AnalysisState>({
    showSamples: true,
    showCurvature: true,
    showProbe: true,
    showCasteljau: true,
    curvatureScale: 'absolute',
    sampleDensity: 18,
    probeT: 0.45,
  });

  // draftPath 是拖拽过程中的临时路径；释放鼠标后才提交到 state.present。
  const [draftPath, setDraftPath] = useState<CurvePath | null>(null);

  // dragRef 保存拖拽状态。用 ref 是因为它变化频繁，但不需要每次都触发 React 重渲染。
  const dragRef = useRef<DragState | null>(null);

  // svgRef 指向真实的 SVG DOM 元素，用于坐标转换。
  const svgRef = useRef<SVGSVGElement | null>(null);

  // 正在显示的路径：拖拽时显示 draftPath，否则显示正式路径。
  const path = draftPath ?? state.present;

  // 下面这些 useMemo 是从当前路径推导出的几何数据。
  // 路径不变时 React 会复用旧结果，避免每次渲染都重新计算。
  const pathD = useMemo(() => pathToD(path), [path]);
  // 将路径拆成线段/贝塞尔段，供后续几何分析复用。
  const segments = useMemo(() => getCurveSegments(path), [path]);
  // 根据采样密度生成曲线采样点。
  const samples = useMemo(() => sampleCurve(path, analysis.sampleDensity), [path, analysis.sampleDensity]);
  // 当前路径采样点中的最大曲率，用于相对曲率模式。
  const peakCurvature = useMemo(
    () => Math.max(0.0001, ...samples.map((sample) => sample.curvature)),
    [samples],
  );
  // 热力图实际使用的归一化标尺：绝对模式用固定值，相对模式用当前最大曲率。
  const curvatureHeatScale =
    analysis.curvatureScale === 'absolute' ? CURVATURE_HEAT_CAP : peakCurvature;
  // 通过采样折线估算曲线长度。
  const curveLength = useMemo(
    () => approximateCurveLength(path, Math.max(analysis.sampleDensity, 24)),
    [path, analysis.sampleDensity],
  );
  // 根据全局 t 计算探针点、切线、法线、曲率和所在段。
  const probe = useMemo(() => evaluatePathAt(path, analysis.probeT), [path, analysis.probeT]);

  // De Casteljau 只适用于贝塞尔段；如果探针落在直线段则为 null。
  const activeCubic = probe && segments[probe.segmentIndex]?.kind === 'cubic'
    ? (segments[probe.segmentIndex] as CubicSegment)
    : null;

  // 根据探针所在贝塞尔段和 localT 计算 De Casteljau 各层点。
  const casteljau = useMemo(
    () => (activeCubic && probe ? deCasteljauLevels(activeCubic, probe.localT) : []),
    [activeCubic, probe],
  );

  // 当前选中的锚点节点，右侧 Selection 面板会显示它的坐标。
  const selectedNode = state.selection
    ? path.nodes.find((node) => node.id === state.selection?.nodeId)
    : null;

  // 拖拽控制柄或锚点时生成一份临时路径。
  // 鼠标释放前先用 draftPath 预览，释放时再 commit 到历史栈。
  const updateDraggedPath = (selection: Exclude<Selection, null>, x: number, y: number, basePath: CurvePath) => {
    // 如果拖的是锚点，就移动锚点并带着两侧控制柄一起平移。
    if (selection.type === 'anchor') {
      return updateNode(basePath, selection.nodeId, (node) => moveNodeAnchor(node, x, y));
    }

    // 如果打开镜像手柄模式，拖动一侧控制柄时要同步计算另一侧控制柄。
    if (state.mirrorHandles) {
      return updateNode(basePath, selection.nodeId, (node) => {
        // draggedHandle 是当前被用户拖动的控制柄。
        const draggedHandle = selection.type === 'inHandle' ? node.inHandle : node.outHandle;
        // mirroredKey 是另一侧控制柄的字段名。
        const mirroredKey = selection.type === 'inHandle' ? 'outHandle' : 'inHandle';
        // mirroredHandle 是另一侧控制柄当前的值。
        const mirroredHandle = selection.type === 'inHandle' ? node.outHandle : node.inHandle;

        // 端点通常只有单侧控制柄；这种情况下只更新被拖动的一侧，不强行创建另一侧。
        if (!draggedHandle || !mirroredHandle) {
          return {
            ...node,
            [selection.type === 'inHandle' ? 'inHandle' : 'outHandle']: {
              ...draggedHandle!,
              x,
              y,
            },
            [selection.type === 'inHandle' ? 'inHandleAuto' : 'outHandleAuto']: false,
          };
        }

        // 镜像手柄模式：另一侧控制柄 = 锚点关于当前拖拽点的对称点。
        return {
          ...node,
          [selection.type === 'inHandle' ? 'inHandle' : 'outHandle']: {
            ...draggedHandle,
            x,
            y,
          },
          [mirroredKey]: {
            ...mirroredHandle,
            x: node.anchor.x * 2 - x,
            y: node.anchor.y * 2 - y,
          },
          inHandleAuto: false,
          outHandleAuto: false,
        };
      });
    }

    // 普通模式：只移动当前被拖动的控制柄。
    return updateNode(basePath, selection.nodeId, (node) => ({
      ...node,
      [selection.type === 'inHandle' ? 'inHandle' : 'outHandle']: {
        ...(selection.type === 'inHandle' ? node.inHandle : node.outHandle)!,
        x,
        y,
      },
      [selection.type === 'inHandle' ? 'inHandleAuto' : 'outHandleAuto']: false,
    }));
  };

  // 点击空白画布：曲线/直线模式下新增点；选择模式下取消选中。
  const handleCanvasPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    // 如果点击目标不是画布背景，就说明点到了锚点/控制柄等元素，交给那些元素自己处理。
    if (event.target !== event.currentTarget && (event.target as SVGElement).dataset.hit !== 'canvas') {
      return;
    }

    // 把鼠标屏幕坐标转换成 SVG 画布坐标。
    const point = getSvgPoint(event.currentTarget, event);

    // 曲线模式或直线模式下，点击空白画布表示新增一个节点。
    if (state.mode === 'curve' || state.mode === 'line') {
      // 根据当前工具决定新增 curve 段还是 line 段。
      const nextPath = addNode(state.present, point.x, point.y, state.mode === 'line' ? 'line' : 'curve');
      // 新增的节点是数组最后一个节点。
      const node = nextPath.nodes[nextPath.nodes.length - 1];
      dispatch({
        type: 'commitPath',
        path: nextPath,
        selection: node ? { type: 'anchor', nodeId: node.id } : null,
      });
      return;
    }

    // 选择模式下点击空白区域表示取消选中。
    dispatch({ type: 'select', selection: null });
  };

  // 开始拖拽锚点或控制柄，记录拖拽开始时的路径作为 basePath。
  const startDrag = (event: PointerEvent<SVGElement>, selection: Exclude<Selection, null>) => {
    // 阻止事件冒泡到 SVG 背景，避免拖点时又触发新增点。
    event.stopPropagation();
    // 获取 SVG 元素，用于坐标转换。
    const svg = svgRef.current;
    if (!svg) {
      return;
    }

    // 记录拖拽起始点。
    const point = getSvgPoint(svg, event);
    dragRef.current = {
      selection,
      lastPoint: point,
      basePath: state.present,
    };
    // 拖拽对象同时也成为当前选中对象。
    dispatch({ type: 'select', selection });
    // 捕获指针，确保鼠标移出圆点后仍能继续收到拖拽事件。
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  // 拖拽过程中只更新 draftPath，让画面实时预览但不污染撤销历史。
  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    // 没有 dragRef 表示当前没有拖拽。
    const drag = dragRef.current;
    if (!drag) {
      return;
    }

    // 计算当前鼠标所在的 SVG 坐标。
    const point = getSvgPoint(event.currentTarget, event);
    // 更新最近位置，便于后续扩展。
    drag.lastPoint = point;
    // 根据拖拽对象和新坐标生成临时路径。
    setDraftPath(updateDraggedPath(drag.selection, point.x, point.y, drag.basePath));
  };

  // 鼠标释放时把 draftPath 正式提交到历史栈。
  const finishDrag = () => {
    // 没有拖拽或没有临时路径时，只需要清理拖拽状态。
    const drag = dragRef.current;
    if (!drag || !draftPath) {
      dragRef.current = null;
      return;
    }

    // 将拖拽结果提交为正式路径，并保留当前选中对象。
    dispatch({ type: 'commitPath', path: draftPath, selection: drag.selection });
    // 清理拖拽状态。
    dragRef.current = null;
    // 清理临时路径，之后画面回到 state.present。
    setDraftPath(null);
  };

  // 将当前 SVG path 序列化为文件并触发浏览器下载。
  const exportSvg = () => {
    // 将当前路径序列化成 SVG 文本。
    const svg = serializeSvg(state.present, CANVAS_WIDTH, CANVAS_HEIGHT);
    // Blob 表示浏览器中的文件对象。
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    // 创建临时下载地址。
    const href = URL.createObjectURL(blob);
    // 创建一个隐藏下载链接。
    const link = document.createElement('a');
    link.href = href;
    link.download = 'curve-maker.svg';
    // 主动点击链接触发下载。
    link.click();
    // 释放临时 URL，避免内存泄漏。
    URL.revokeObjectURL(href);
  };

  return (
    // main 是整个应用外框，内部按“顶部工具栏 + 中央编辑区 + 底部状态栏”组织。
    <main className="flex min-h-screen flex-col bg-[#f7f5f0] text-zinc-900">
      {/* 顶部工具栏：负责模式切换、历史操作和导出。 */}
      <header className="flex h-16 shrink-0 items-center justify-between border-b border-zinc-200 bg-[#fbfaf7]/90 px-5 backdrop-blur">
        <div>
          <h1 className="text-base font-semibold tracking-normal">Curve Maker</h1>
          <p className="text-xs text-zinc-500">{modeLabel[state.mode]}工具 · {state.present.nodes.length} 个点</p>
        </div>
        <div className="flex items-center gap-2">
          {/* active 控制按钮是否高亮；点击后通过 dispatch 切换工具模式。 */}
          <ToolButton active={state.mode === 'select'} label="选择" onClick={() => dispatch({ type: 'setMode', mode: 'select' })}>
            <MousePointer2 size={18} />
          </ToolButton>
          <ToolButton active={state.mode === 'curve'} label="贝塞尔曲线" onClick={() => dispatch({ type: 'setMode', mode: 'curve' })}>
            <PenTool size={18} />
          </ToolButton>
          <ToolButton active={state.mode === 'line'} label="直线" onClick={() => dispatch({ type: 'setMode', mode: 'line' })}>
            <Waypoints size={18} />
          </ToolButton>
          <div className="mx-2 h-8 w-px bg-zinc-200" />
          <ToolButton label="撤销" onClick={() => dispatch({ type: 'undo' })}>
            <RotateCcw size={18} />
          </ToolButton>
          <ToolButton label="重做" onClick={() => dispatch({ type: 'redo' })}>
            <RotateCw size={18} />
          </ToolButton>
          <ToolButton label="删除选中点" onClick={() => dispatch({ type: 'deleteSelection' })}>
            <Trash2 size={18} />
          </ToolButton>
          <ToolButton label="清空画板" onClick={() => dispatch({ type: 'clearCanvas' })}>
            <FileX2 size={18} />
          </ToolButton>
          <ToolButton label={state.showHandles ? '隐藏控制柄' : '显示控制柄'} onClick={() => dispatch({ type: 'toggleHandles' })}>
            {state.showHandles ? <Eye size={18} /> : <EyeOff size={18} />}
          </ToolButton>
          <button
            type="button"
            onClick={exportSvg}
            className="ml-2 inline-flex h-10 items-center gap-2 rounded-md bg-[#126f68] px-4 text-sm font-medium text-white shadow-sm transition hover:bg-[#0f5f59]"
          >
            <Download size={17} />
            SVG
          </button>
        </div>
      </header>

      {/* 中间区域：左侧是 SVG 画布，右侧是属性和分析面板。 */}
      <div className="grid min-h-0 flex-1 grid-cols-[1fr_280px]">
        <section className="min-w-0 overflow-hidden bg-slate-950 p-5">
          <div className="h-full overflow-hidden rounded-lg border border-slate-700 bg-slate-950 shadow-2xl">
            <svg
              ref={svgRef}
              // viewBox 建立内部画布坐标系，不等同于屏幕像素。
              viewBox={`0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}`}
              className="h-full w-full touch-none"
              role="application"
              aria-label="曲线画布"
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishDrag}
              onPointerCancel={finishDrag}
            >
              {/* defs 定义网格纹理，后面的 rect 会引用这些 pattern。 */}
              <defs>
                <pattern id="grid-small" width="24" height="24" patternUnits="userSpaceOnUse">
                  <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#1e293b" strokeWidth="1" />
                </pattern>
                <pattern id="grid-large" width="120" height="120" patternUnits="userSpaceOnUse">
                  <rect width="120" height="120" fill="url(#grid-small)" />
                  <path d="M 120 0 L 0 0 0 120" fill="none" stroke="#334155" strokeWidth="1.2" />
                </pattern>
              </defs>
              {/* data-hit="canvas" 用于区分“点击背景”和“点击控制点”。 */}
              <rect data-hit="canvas" width={CANVAS_WIDTH} height={CANVAS_HEIGHT} fill="url(#grid-large)" />

              {/* 曲率热力图层：用很多短线段近似整条曲线，并按曲率上色。 */}
              {analysis.showCurvature &&
                // slice(1) 从第二个采样点开始，每个点和前一个点连成一小段线。
                samples.slice(1).map((sample, index) => {
                  const previous = samples[index];
                  return (
                    <line
                      key={`heat-${sample.segmentIndex}-${sample.localT}-${index}`}
                      x1={previous.point.x}
                      y1={previous.point.y}
                      x2={sample.point.x}
                      y2={sample.point.y}
                      stroke={heatColor(sample.curvature / curvatureHeatScale)}
                      strokeWidth={path.strokeWidth + 7}
                      strokeLinecap="round"
                      opacity="0.9"
                    />
                  );
                })}

              {/* 主曲线层：真正的 SVG path。 */}
              {pathD && (
                <path
                  d={pathD}
                  fill="none"
                  stroke={analysis.showCurvature ? '#f8fafc' : path.stroke}
                  strokeWidth={path.strokeWidth}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={analysis.showCurvature ? 0.92 : 1}
                />
              )}

              {/* 参数采样点层：展示曲线被离散采样后的点。 */}
              {analysis.showSamples &&
                // React 的 map 会为每个采样点生成一个 SVG circle。
                samples.map((sample, index) => (
                  <circle
                    key={`sample-${index}`}
                    cx={sample.point.x}
                    cy={sample.point.y}
                    r="4.5"
                    fill="#020617"
                    stroke="#67e8f9"
                    strokeWidth="2"
                    opacity="0.9"
                  />
                ))}

              {/* 探针层：显示当前 t 对应的点、切线、法线和曲率数值。 */}
              {analysis.showProbe && probe && (
                <g>
                  {/* 黄色实线表示切线方向。 */}
                  <line
                    x1={probe.point.x - probe.tangent.x * 95}
                    y1={probe.point.y - probe.tangent.y * 95}
                    x2={probe.point.x + probe.tangent.x * 95}
                    y2={probe.point.y + probe.tangent.y * 95}
                    stroke="#facc15"
                    strokeWidth="3"
                    strokeLinecap="round"
                  />
                  {/* 红色虚线表示法线方向。 */}
                  <line
                    x1={probe.point.x - probe.normal.x * 70}
                    y1={probe.point.y - probe.normal.y * 70}
                    x2={probe.point.x + probe.normal.x * 70}
                    y2={probe.point.y + probe.normal.y * 70}
                    stroke="#fb7185"
                    strokeWidth="2.5"
                    strokeDasharray="8 6"
                    strokeLinecap="round"
                  />
                  {/* 黄色圆点是探针当前位置。 */}
                  <circle cx={probe.point.x} cy={probe.point.y} r="11" fill="#facc15" stroke="#020617" strokeWidth="4" />
                  {/* 文本标注显示全局 t、所在段和曲率。 */}
                  <text
                    x={probe.point.x + 18}
                    y={probe.point.y - 18}
                    fill="#fde68a"
                    fontSize="24"
                    fontWeight="700"
                  >
                    t={analysis.probeT.toFixed(2)} seg={probe.segmentIndex + 1} κ={probe.curvature.toFixed(4)}
                  </text>
                </g>
              )}

              {/* De Casteljau 辅助层：只做算法展示，不参与鼠标交互。 */}
              {analysis.showCasteljau && casteljau.length > 0 && (
                <g pointerEvents="none" opacity="0.58">
                  {/* 每一层插值点用 polyline 连起来，形成算法构造线。 */}
                  {casteljau.slice(0, -1).map((level, levelIndex) => (
                    <polyline
                      key={`casteljau-line-${levelIndex}`}
                      points={joinPoints(level)}
                      fill="none"
                      stroke={['#f97316', '#c084fc', '#facc15'][levelIndex]}
                      strokeWidth={2.4 - levelIndex * 0.2}
                      strokeDasharray={levelIndex === 0 ? '10 10' : '6 8'}
                      opacity={0.75}
                    />
                  ))}
                  {/* flatMap 把多层点展开成一组圆点来渲染。 */}
                  {casteljau.flatMap((level, levelIndex) =>
                    level.map((point, index) => (
                      <circle
                        key={`casteljau-point-${levelIndex}-${index}`}
                        cx={point.x}
                        cy={point.y}
                        r={levelIndex === casteljau.length - 1 ? 8 : 4.5}
                        fill={levelIndex === casteljau.length - 1 ? '#f97316' : '#020617'}
                        stroke={['#f97316', '#c084fc', '#facc15', '#f97316'][levelIndex]}
                        strokeWidth="2.4"
                      />
                    )),
                  )}
                </g>
              )}

              {/* 贝塞尔控制柄层：青色点是真正可以拖动改变曲线的控制点。 */}
              {state.showHandles &&
                // 从第二个节点开始，每个节点和前一个节点组成一段贝塞尔曲线。
                path.nodes.slice(1).map((node, index) => {
                  const previous = path.nodes[index];
                  // 直线段没有贝塞尔控制柄，控制柄缺失时也不渲染。
                  if (node.segmentType !== 'curve' || !previous.outHandle || !node.inHandle) {
                    return null;
                  }

                  return (
                    <g key={`${previous.id}-${node.id}-handles`} className="text-cyan-300">
                      <>
                        <line
                          x1={previous.anchor.x}
                          y1={previous.anchor.y}
                          x2={previous.outHandle.x}
                          y2={previous.outHandle.y}
                          stroke="currentColor"
                          strokeWidth="2.2"
                        />
                        <circle
                          cx={previous.outHandle.x}
                          cy={previous.outHandle.y}
                          r="10"
                          fill="#020617"
                          stroke="currentColor"
                          strokeWidth="3"
                          className="cursor-grab"
                          // 拖动前一个节点的 outHandle。
                          onPointerDown={(event) => startDrag(event, { type: 'outHandle', nodeId: previous.id })}
                        />
                        <line
                          x1={node.anchor.x}
                          y1={node.anchor.y}
                          x2={node.inHandle.x}
                          y2={node.inHandle.y}
                          stroke="currentColor"
                          strokeWidth="2.2"
                        />
                        <circle
                          cx={node.inHandle.x}
                          cy={node.inHandle.y}
                          r="10"
                          fill="#020617"
                          stroke="currentColor"
                          strokeWidth="3"
                          className="cursor-grab"
                          // 拖动当前节点的 inHandle。
                          onPointerDown={(event) => startDrag(event, { type: 'inHandle', nodeId: node.id })}
                        />
                      </>
                    </g>
                  );
                })}

              {/* 锚点层：白色/黄色大点是用户实际点下的路径节点。 */}
              {path.nodes.map((node) => {
                // 当前锚点被选中时用黄色高亮。
                const active = state.selection?.type === 'anchor' && state.selection.nodeId === node.id;
                return (
                  <circle
                    key={node.id}
                    cx={node.anchor.x}
                    cy={node.anchor.y}
                    r={active ? 12 : 10}
                    fill={active ? '#facc15' : '#020617'}
                    stroke="#e2e8f0"
                    strokeWidth="3"
                    className="cursor-grab"
                    // 拖动锚点会移动该节点和它的控制柄。
                    onPointerDown={(event) => startDrag(event, { type: 'anchor', nodeId: node.id })}
                  />
                );
              })}
            </svg>
          </div>
        </section>

        {/* 右侧属性面板：既包含编辑属性，也包含几何分析开关。 */}
        <aside className="border-l border-slate-800 bg-slate-950 p-5 text-slate-100">
          <div className="mb-7 flex items-center gap-3">
            <CircleDot className="text-cyan-300" size={22} />
            <div>
              <h2 className="text-sm font-semibold">属性</h2>
              <p className="text-xs text-slate-400">{selectedNode ? '已选中路径点' : '未选中路径点'}</p>
            </div>
          </div>

          <div className="space-y-6">
            <label className="block">
              <span className="mb-2 block text-xs font-medium text-slate-400">颜色</span>
              <div className="flex items-center gap-3">
                <input
                  aria-label="线条颜色"
                  type="color"
                  value={state.present.stroke}
                  // 颜色输入变化后提交 setStroke 命令。
                  onChange={(event) => dispatch({ type: 'setStroke', stroke: event.target.value })}
                  className="h-10 w-12 cursor-pointer rounded border border-slate-700 bg-slate-900 p-1"
                />
                <span className="font-mono text-sm text-slate-300">{state.present.stroke}</span>
              </div>
            </label>

            <label className="block">
              <span className="mb-2 flex items-center justify-between text-xs font-medium text-slate-400">
                <span>线宽</span>
                <span>{state.present.strokeWidth}px</span>
              </span>
              <input
                aria-label="线宽"
                type="range"
                min="1"
                max="18"
                value={state.present.strokeWidth}
                // range 的值是字符串，Number(...) 转成数字后再写入状态。
                onChange={(event) =>
                  dispatch({ type: 'setStrokeWidth', strokeWidth: Number(event.target.value) })
                }
                className="w-full accent-cyan-300"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                // 切换开放/闭合路径。
                onClick={() => dispatch({ type: 'toggleClosed' })}
                className={`flex h-10 items-center justify-center rounded-md border text-sm font-medium transition ${
                  state.present.closed
                    ? 'border-cyan-400/60 bg-cyan-400/15 text-cyan-100'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
                }`}
              >
                {state.present.closed ? '闭合' : '开放'}
              </button>

              <button
                type="button"
                // 切换镜像手柄约束。
                onClick={() => dispatch({ type: 'toggleMirrorHandles' })}
                className={`flex h-10 items-center justify-center rounded-md border text-sm font-medium transition ${
                  state.mirrorHandles
                    ? 'border-cyan-400/60 bg-cyan-400/15 text-cyan-100'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
                }`}
              >
                镜像手柄
              </button>
            </div>
          </div>

          <div className="mt-8 border-t border-slate-800 pt-5">
            <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase text-slate-400">
              <Sparkles size={14} />
              Analysis
            </h3>
            <div className="grid gap-2">
              <Toggle
                checked={analysis.showCurvature}
                label="曲率热力图"
                // setAnalysis 使用函数式写法，确保基于最新状态更新。
                onChange={() => setAnalysis((value) => ({ ...value, showCurvature: !value.showCurvature }))}
              />
              <Toggle
                checked={analysis.showSamples}
                label="采样点"
                // 切换采样点可视化层。
                onChange={() => setAnalysis((value) => ({ ...value, showSamples: !value.showSamples }))}
              />
              <Toggle
                checked={analysis.showProbe}
                label="切线 / 法线"
                // 切换探针、切线和法线显示。
                onChange={() => setAnalysis((value) => ({ ...value, showProbe: !value.showProbe }))}
              />
              <Toggle
                checked={analysis.showCasteljau}
                label="De Casteljau"
                // 切换 De Casteljau 算法辅助层。
                onChange={() => setAnalysis((value) => ({ ...value, showCasteljau: !value.showCasteljau }))}
              />
            </div>

            {/* 曲率标尺：绝对模式颜色稳定，相对模式更突出当前曲线内部差异。 */}
            <div className="mt-5">
              <span className="mb-2 block text-xs font-medium text-slate-400">曲率标尺</span>
              <div className="grid grid-cols-2 rounded-md border border-slate-700 bg-slate-900 p-1">
                <button
                  type="button"
                  // 绝对曲率使用固定上限 CURVATURE_HEAT_CAP。
                  onClick={() => setAnalysis((value) => ({ ...value, curvatureScale: 'absolute' }))}
                  className={`h-8 rounded text-sm transition ${
                    analysis.curvatureScale === 'absolute'
                      ? 'bg-cyan-400/20 text-cyan-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  绝对
                </button>
                <button
                  type="button"
                  // 相对曲率使用当前路径的最大曲率 peakCurvature。
                  onClick={() => setAnalysis((value) => ({ ...value, curvatureScale: 'relative' }))}
                  className={`h-8 rounded text-sm transition ${
                    analysis.curvatureScale === 'relative'
                      ? 'bg-cyan-400/20 text-cyan-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  相对
                </button>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                {analysis.curvatureScale === 'absolute'
                  ? `κ / ${CURVATURE_HEAT_CAP}`
                  : 'κ / max(κ)'}
              </p>
            </div>

            <label className="mt-5 block">
              <span className="mb-2 flex items-center justify-between text-xs font-medium text-slate-400">
                <span>采样密度</span>
                <span>{analysis.sampleDensity}</span>
              </span>
              <input
                aria-label="采样密度"
                type="range"
                min="6"
                max="48"
                value={analysis.sampleDensity}
                // 调整每段曲线的采样数量，会影响热力图、采样点和长度估算。
                onChange={(event) =>
                  setAnalysis((value) => ({ ...value, sampleDensity: Number(event.target.value) }))
                }
                className="w-full accent-cyan-300"
              />
            </label>

            <label className="mt-5 block">
              <span className="mb-2 flex items-center justify-between text-xs font-medium text-slate-400">
                <span>探针 t</span>
                <span>{analysis.probeT.toFixed(2)}</span>
              </span>
              <input
                aria-label="探针参数"
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={analysis.probeT}
                // 调整全局路径参数 t，用于移动探针。
                onChange={(event) => setAnalysis((value) => ({ ...value, probeT: Number(event.target.value) }))}
                className="w-full accent-yellow-300"
              />
            </label>

            {/* 显示 De Casteljau 当前绑定的曲线段和段内参数。 */}
            <div className="mt-5 rounded-md border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-300">
              De Casteljau 跟随探针：
              <span className="ml-1 text-orange-300">
                {probe && activeCubic
                  ? `Segment ${probe.segmentIndex + 1}, local t=${probe.localT.toFixed(2)}`
                  : '当前探针不在贝塞尔段'}
              </span>
            </div>
          </div>

          <div className="mt-8 border-t border-slate-800 pt-5">
            <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase text-slate-400">
              <Activity size={14} />
              Geometry
            </h3>
            <dl className="space-y-2 text-sm">
              {/* 曲线长度通过采样折线近似得到。 */}
              <div className="flex justify-between">
                <dt className="text-slate-400">长度估算</dt>
                <dd>{Math.round(curveLength)}</dd>
              </div>
              {/* segments.length 是当前路径拆分后的几何段数量。 */}
              <div className="flex justify-between">
                <dt className="text-slate-400">曲线段</dt>
                <dd>{segments.length}</dd>
              </div>
              {/* samples.length 是当前采样密度下的采样点总数。 */}
              <div className="flex justify-between">
                <dt className="text-slate-400">采样数</dt>
                <dd>{samples.length}</dd>
              </div>
              {/* peakCurvature 是当前所有采样点中的最大曲率。 */}
              <div className="flex justify-between">
                <dt className="text-slate-400">最大曲率</dt>
                <dd>{peakCurvature.toFixed(4)}</dd>
              </div>
            </dl>
          </div>

          <div className="mt-8 border-t border-slate-800 pt-5">
            <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase text-slate-400">
              <Axis3d size={14} />
              Selection
            </h3>
            <dl className="space-y-2 text-sm">
              {/* selection 可能是 anchor、inHandle、outHandle 或 none。 */}
              <div className="flex justify-between">
                <dt className="text-slate-400">类型</dt>
                <dd>{state.selection?.type ?? 'none'}</dd>
              </div>
              {/* 只有选中锚点时才显示锚点坐标。 */}
              <div className="flex justify-between">
                <dt className="text-slate-400">X</dt>
                <dd>{selectedNode ? Math.round(selectedNode.anchor.x) : '-'}</dd>
              </div>
              {/* 没有选中锚点时显示 '-'。 */}
              <div className="flex justify-between">
                <dt className="text-slate-400">Y</dt>
                <dd>{selectedNode ? Math.round(selectedNode.anchor.y) : '-'}</dd>
              </div>
            </dl>
          </div>
        </aside>
      </div>
      {/* 底部状态栏：用紧凑形式显示当前模式和关键几何统计量。 */}
      <footer className="flex h-9 shrink-0 items-center justify-between border-t border-slate-800 bg-slate-950 px-5 text-xs text-slate-400">
        <span className="inline-flex items-center gap-2">
          <Grid3X3 size={14} />
          {modeLabel[state.mode]} · points {state.present.nodes.length} · segments {segments.length}
        </span>
        <span>
          length {Math.round(curveLength)} · samples {samples.length} · probe t {analysis.probeT.toFixed(2)}
        </span>
      </footer>
    </main>
  );
}
