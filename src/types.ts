// 画布里的基础二维点。id 用来在拖拽和选中时稳定定位这个点。
export type Point = {
  // 点的唯一标识，React 渲染和拖拽选择都依赖它。
  id: string;
  // SVG 画布坐标系中的横坐标。
  x: number;
  // SVG 画布坐标系中的纵坐标。
  y: number;
};

// 当前节点和前一个节点之间的段类型：曲线或直线。
export type SegmentType = 'curve' | 'line';

// 一个 PathNode 表示用户点下的一个锚点。
// 贝塞尔曲线段由“前一个节点的 outHandle”和“当前节点的 inHandle”共同决定。
export type PathNode = {
  // 节点唯一标识。
  id: string;
  // 用户实际点下的锚点。
  anchor: Point;
  // 入控制柄：决定前一段贝塞尔曲线到达当前锚点时的方向。
  inHandle?: Point;
  // 出控制柄：决定当前锚点离开时的方向。
  outHandle?: Point;
  // true/undefined 表示控制柄由自动平滑算法生成；false 表示用户手动拖过，需要保留。
  inHandleAuto?: boolean;
  outHandleAuto?: boolean;
  // 当前节点与前一个节点之间使用曲线还是直线连接。
  segmentType: SegmentType;
};

// 当前画板上的完整路径。第一版只管理一条路径。
export type CurvePath = {
  // 路径上的全部节点，顺序决定曲线连接顺序。
  nodes: PathNode[];
  // 主曲线颜色。
  stroke: string;
  // 主曲线线宽。
  strokeWidth: number;
  // 是否闭合路径。
  closed: boolean;
};

// 当前工具模式。
export type ToolMode = 'select' | 'curve' | 'line';

// 当前被选中的编辑对象：锚点、入控制柄、出控制柄，或没有选中。
export type Selection =
  | { type: 'anchor'; nodeId: string }
  | { type: 'inHandle'; nodeId: string }
  | { type: 'outHandle'; nodeId: string }
  | null;
