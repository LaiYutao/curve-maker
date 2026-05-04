import type { CurvePath, PathNode, Point, SegmentType } from './types';

// 保留两位小数，避免 SVG path 字符串里出现过长的小数。
const round = (value: number) => Math.round(value * 100) / 100;

// 将 value 限制在 [min, max] 区间内，常用于参数和颜色标尺归一化。
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

// 创建一个二维点；如果外部没有传 id，就用浏览器的 crypto API 生成唯一 id。
export const createPoint = (x: number, y: number, id: string = crypto.randomUUID()): Point => ({
  id,
  x,
  y,
});

// 创建一条空路径，作为编辑器启动或清空后的默认路径状态。
export const createInitialPath = (): CurvePath => ({
  nodes: [],
  stroke: '#222f3e',
  strokeWidth: 4,
  closed: false,
});

// SVG path 命令要求形如 "x y" 的坐标字符串，这里统一转换格式。
export const pointToString = (point: Point) => `${round(point.x)} ${round(point.y)}`;

// 直线段的计算结构：只需要起点和终点。
export type LineSegment = {
  kind: 'line';
  from: Point;
  to: Point;
};

// 三次贝塞尔段的计算结构：起点、两个控制点、终点。
export type CubicSegment = {
  kind: 'cubic';
  from: Point;
  control1: Point;
  control2: Point;
  to: Point;
};

// 一条路径可以由直线段和三次贝塞尔段混合组成。
export type CurveSegment = LineSegment | CubicSegment;

// 采样点结构：不仅保存曲线上的点，还保存该点处的切线、法线、曲率和所在段。
export type CurveSample = {
  point: Point;
  tangent: Point;
  normal: Point;
  curvature: number;
  segmentIndex: number;
  localT: number;
};

// 把结构化路径转换成 SVG path 的 d 字符串。
// M 是移动到起点，L 是直线段，C 是三次贝塞尔曲线段。
export const pathToD = (path: CurvePath): string => {
  // first 是第一个节点，rest 是后面的节点；没有第一个节点说明路径为空。
  const [first, ...rest] = path.nodes;

  // 空路径无法生成 SVG path，返回空字符串即可。
  if (!first) {
    return '';
  }

  // SVG path 的第一条命令是 M，表示把笔移动到第一个锚点。
  const parts = [`M ${pointToString(first.anchor)}`];

  // 从第二个节点开始，每个节点都和前一个节点组成一段线或贝塞尔曲线。
  rest.forEach((node, index) => {
    // rest 的 index 比原 nodes 少 1，所以 path.nodes[index] 正好是当前 node 的前一个节点。
    const previous = path.nodes[index];

    // 如果当前段是直线，或者控制柄不完整，就退化为 L 直线命令。
    if (node.segmentType === 'line' || !previous.outHandle || !node.inHandle) {
      parts.push(`L ${pointToString(node.anchor)}`);
      return;
    }

    // C 命令表示三次贝塞尔曲线：前节点出控制柄、当前节点入控制柄、当前锚点。
    parts.push(
      `C ${pointToString(previous.outHandle)} ${pointToString(node.inHandle)} ${pointToString(
        node.anchor,
      )}`,
    );
  });

  // Z 命令表示闭合路径；至少三个点才有闭合意义。
  if (path.closed && path.nodes.length > 2) {
    parts.push('Z');
  }

  // 多条 SVG path 命令用空格拼接成最终 d 字符串。
  return parts.join(' ');
};

// 导出时使用：把当前路径包成一个完整的 SVG 文档字符串。
export const serializeSvg = (path: CurvePath, width: number, height: number): string => {
  // 先把内部路径结构转换成 SVG path 的 d 字符串。
  const d = pathToD(path);

  // 如果路径为空，就不输出 path 元素，只输出背景。
  const pathMarkup = d
    ? `<path d="${d}" fill="none" stroke="${path.stroke}" stroke-width="${path.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`
    : '';

  // 返回完整 SVG 文档。join('\n') 只是为了导出的文件更可读。
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    '  <rect width="100%" height="100%" fill="#fbfaf7" />',
    `  ${pathMarkup}`,
    '</svg>',
  ].join('\n');
};

// 将节点列表拆成更适合计算的线段数组。
// 后续采样、曲率、De Casteljau 都基于这个中间结构。
export const getCurveSegments = (path: CurvePath): CurveSegment[] => {
  // segments 是后续几何计算使用的段数组。
  const segments: CurveSegment[] = [];

  // 从第二个节点开始遍历，因为每一段都需要“前一个节点 + 当前节点”。
  path.nodes.slice(1).forEach((node, index) => {
    // 当前节点的前一个节点。
    const previous = path.nodes[index];

    // 直线段或控制柄缺失时，按线段处理。
    if (node.segmentType === 'line' || !previous.outHandle || !node.inHandle) {
      segments.push({
        kind: 'line',
        from: previous.anchor,
        to: node.anchor,
      });
      return;
    }

    // 控制柄完整时，构造一个三次贝塞尔段。
    segments.push({
      kind: 'cubic',
      from: previous.anchor,
      control1: previous.outHandle,
      control2: node.inHandle,
      to: node.anchor,
    });
  });

  // 返回统一的几何段数组，供求值、采样、曲率等函数使用。
  return segments;
};

// 线性插值：t=0 得到 a，t=1 得到 b，中间值落在线段 a-b 上。
const interpolate = (a: Point, b: Point, t: number, id = 'interpolated'): Point =>
  createPoint(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, id);

// 计算某一段在参数 t 处的点。直线直接插值，三次贝塞尔使用标准 Bernstein 多项式。
export const evaluateSegment = (segment: CurveSegment, t: number): Point => {
  // 直线段的点就是起点到终点的线性插值。
  if (segment.kind === 'line') {
    return interpolate(segment.from, segment.to, t, 'line-sample');
  }

  // mt 表示 1 - t，写出来可以让贝塞尔公式更清晰。
  const mt = 1 - t;

  // 三次贝塞尔 Bernstein 形式，x 和 y 分量分别计算。
  return createPoint(
    mt ** 3 * segment.from.x +
      3 * mt ** 2 * t * segment.control1.x +
      3 * mt * t ** 2 * segment.control2.x +
      t ** 3 * segment.to.x,
    mt ** 3 * segment.from.y +
      3 * mt ** 2 * t * segment.control1.y +
      3 * mt * t ** 2 * segment.control2.y +
      t ** 3 * segment.to.y,
    'curve-sample',
  );
};

// 一阶导数代表曲线在 t 处的切线方向。
export const segmentDerivative = (segment: CurveSegment, t: number): Point => {
  // 直线的一阶导数是常量，也就是终点减起点。
  if (segment.kind === 'line') {
    return createPoint(segment.to.x - segment.from.x, segment.to.y - segment.from.y, 'line-derivative');
  }

  // 三次贝塞尔的一阶导数是二次曲线。
  const mt = 1 - t;
  return createPoint(
    3 * mt ** 2 * (segment.control1.x - segment.from.x) +
      6 * mt * t * (segment.control2.x - segment.control1.x) +
      3 * t ** 2 * (segment.to.x - segment.control2.x),
    3 * mt ** 2 * (segment.control1.y - segment.from.y) +
      6 * mt * t * (segment.control2.y - segment.control1.y) +
      3 * t ** 2 * (segment.to.y - segment.control2.y),
    'curve-derivative',
  );
};

// 二阶导数描述切线方向的变化，用于曲率计算。
export const segmentSecondDerivative = (segment: CurveSegment, t: number): Point => {
  // 直线没有弯曲，二阶导数为 0。
  if (segment.kind === 'line') {
    return createPoint(0, 0, 'line-second-derivative');
  }

  // 三次贝塞尔的二阶导数是一次曲线，用于描述切线变化速度。
  return createPoint(
    6 * (1 - t) * (segment.control2.x - 2 * segment.control1.x + segment.from.x) +
      6 * t * (segment.to.x - 2 * segment.control2.x + segment.control1.x),
    6 * (1 - t) * (segment.control2.y - 2 * segment.control1.y + segment.from.y) +
      6 * t * (segment.to.y - 2 * segment.control2.y + segment.control1.y),
    'curve-second-derivative',
  );
};

// 曲率公式：kappa = |x'y'' - y'x''| / (x'^2 + y'^2)^(3/2)。
// 数值越大，说明这一小段弯得越急。
export const segmentCurvature = (segment: CurveSegment, t: number): number => {
  // d1 是一阶导数，d2 是二阶导数。
  const d1 = segmentDerivative(segment, t);
  const d2 = segmentSecondDerivative(segment, t);

  // 分子是二维叉积的绝对值，反映方向变化。
  const numerator = Math.abs(d1.x * d2.y - d1.y * d2.x);

  // 分母是速度长度的三次方。
  const denominator = (d1.x ** 2 + d1.y ** 2) ** 1.5;

  // 避免除以 0；速度为 0 时无法稳定定义曲率，这里按 0 处理。
  return denominator === 0 ? 0 : numerator / denominator;
};

// 返回单位切线和单位法线。法线是把切线旋转 90 度得到的。
const unitVectorsAt = (segment: CurveSegment, t: number): { tangent: Point; normal: Point } => {
  // 一阶导数给出切线方向，但长度不一定是 1。
  const derivative = segmentDerivative(segment, t);

  // 计算导数向量长度；如果长度为 0，用 1 兜底避免除 0。
  const length = Math.hypot(derivative.x, derivative.y) || 1;

  // 单位切线 = 导数 / 导数长度。
  const tangent = createPoint(derivative.x / length, derivative.y / length, 'unit-tangent');

  return {
    tangent,
    // 将 (x, y) 旋转 90 度得到 (-y, x)，作为单位法线。
    normal: createPoint(-tangent.y, tangent.x, 'unit-normal'),
  };
};

// 对每一段曲线按固定密度采样，生成热力图、采样点、长度估算所需的数据。
export const sampleCurve = (path: CurvePath, samplesPerSegment: number): CurveSample[] => {
  // 先把节点路径拆成可计算的段。
  const segments = getCurveSegments(path);

  // 最终返回的采样点列表。
  const samples: CurveSample[] = [];

  // 对每一段分别采样。
  segments.forEach((segment, segmentIndex) => {
    // 每段至少采两个点，保证起点和终点都有。
    const count = Math.max(2, samplesPerSegment);

    // i/count 得到当前段内的 localT。
    for (let i = 0; i <= count; i += 1) {
      // 相邻段共享端点；跳过后续段的第一个点，避免重复采样点。
      if (segmentIndex > 0 && i === 0) {
        continue;
      }
      const localT = i / count;
      // 同一参数位置同时计算切线和法线。
      const vectors = unitVectorsAt(segment, localT);
      samples.push({
        point: evaluateSegment(segment, localT),
        tangent: vectors.tangent,
        normal: vectors.normal,
        curvature: segmentCurvature(segment, localT),
        segmentIndex,
        localT,
      });
    }
  });

  return samples;
};

// 用采样折线近似曲线长度。贝塞尔曲线长度通常没有简单闭式解，所以这里用数值近似。
export const approximateCurveLength = (path: CurvePath, samplesPerSegment: number): number => {
  // 先把曲线离散成采样折线。
  const samples = sampleCurve(path, samplesPerSegment);

  // 将相邻采样点之间的欧氏距离累加，得到曲线长度近似。
  return samples.slice(1).reduce((total, sample, index) => {
    const previous = samples[index].point;
    return total + Math.hypot(sample.point.x - previous.x, sample.point.y - previous.y);
  }, 0);
};

// 把整条路径的全局 t 映射到具体段和该段内的 localT。
// 例如 3 段路径中 globalT=0.5 会落到第 2 段附近。
export const evaluatePathAt = (path: CurvePath, globalT: number): CurveSample | null => {
  // 全局路径先拆成段。
  const segments = getCurveSegments(path);

  // 没有任何段时，探针没有可显示的位置。
  if (segments.length === 0) {
    return null;
  }

  // 把全局 t 限制在 [0, 1]。
  const clampedT = clamp(globalT, 0, 1);

  // 将 [0,1] 放大到段数量范围，例如 3 段时是 [0,3]。
  const scaledT = clampedT * segments.length;

  // floor 后得到当前所在段；最后一个点需要特殊处理，避免越界。
  const segmentIndex = Math.min(segments.length - 1, Math.floor(scaledT));

  // localT 是当前段内部的 t。
  const localT = segmentIndex === segments.length - 1 && clampedT === 1 ? 1 : scaledT - segmentIndex;

  // 取出当前段并计算它在 localT 处的向量信息。
  const segment = segments[segmentIndex];
  const vectors = unitVectorsAt(segment, localT);

  // 返回探针需要的完整信息。
  return {
    point: evaluateSegment(segment, localT),
    tangent: vectors.tangent,
    normal: vectors.normal,
    curvature: segmentCurvature(segment, localT),
    segmentIndex,
    localT,
  };
};

// De Casteljau 构造过程：对 4 个贝塞尔控制点做三层线性插值。
// 返回每一层点，App 会把这些点和连线画成算法可视化辅助层。
export const deCasteljauLevels = (segment: CubicSegment, t: number): Point[][] => {
  // 第 0 层是原始四个控制点。
  const level0 = [segment.from, segment.control1, segment.control2, segment.to];

  // 第 1 层：在 P0-P1、P1-P2、P2-P3 上分别插值。
  const level1 = [
    interpolate(level0[0], level0[1], t, 'casteljau-1a'),
    interpolate(level0[1], level0[2], t, 'casteljau-1b'),
    interpolate(level0[2], level0[3], t, 'casteljau-1c'),
  ];

  // 第 2 层：继续在第 1 层相邻点之间插值。
  const level2 = [
    interpolate(level1[0], level1[1], t, 'casteljau-2a'),
    interpolate(level1[1], level1[2], t, 'casteljau-2b'),
  ];

  // 第 3 层：最后一个插值点，就是曲线在参数 t 处的点。
  const level3 = [interpolate(level2[0], level2[1], t, 'casteljau-point')];

  // 返回所有层，便于 UI 把每一层的线段和点画出来。
  return [level0, level1, level2, level3];
};

// 深拷贝节点，避免在自动平滑时直接修改原路径对象。
const cloneNode = (node: PathNode): PathNode => ({
  ...node,
  anchor: { ...node.anchor },
  inHandle: node.inHandle ? { ...node.inHandle } : undefined,
  outHandle: node.outHandle ? { ...node.outHandle } : undefined,
});

// 当路径只有两个点时，生成一对带轻微法向偏移的控制柄，让初始曲线不是直线。
const makeTwoPointHandles = (
  start: Point,
  end: Point,
  startHandleId: string,
  endHandleId: string,
): { outHandle: Point; inHandle: Point } => {
  // 起点到终点的方向向量。
  const dx = end.x - start.x;
  const dy = end.y - start.y;

  // 线段长度，用于归一化和决定弯曲幅度。
  const length = Math.hypot(dx, dy) || 1;

  // 法线方向：把方向向量 (dx, dy) 旋转 90 度得到 (-dy, dx)，再除以长度。
  const normalX = -dy / length;
  const normalY = dx / length;

  // 初始弯曲幅度随线段长度变化，但限制在 28 到 120 像素之间。
  const bend = clamp(length * 0.18, 28, 120);

  return {
    outHandle: createPoint(start.x + dx / 3 + normalX * bend, start.y + dy / 3 + normalY * bend, startHandleId),
    inHandle: createPoint(end.x - dx / 3 + normalX * bend, end.y - dy / 3 + normalY * bend, endHandleId),
  };
};

const controlPoint = (id: string, x: number, y: number): Point => createPoint(x, y, id);

// 自动平滑算法：用户只点锚点，这里根据相邻锚点推导贝塞尔控制柄。
// 没被用户手动拖过的控制柄会自动更新；手动拖过的控制柄会被保留。
const smoothCurveNodes = (nodes: PathNode[]): PathNode[] => {
  // 先复制节点，保持函数对外部数据没有副作用。
  const nextNodes = nodes.map(cloneNode);

  // 逐个节点检查它和下一个节点组成的曲线段。
  nextNodes.forEach((node, index) => {
    const next = nextNodes[index + 1];

    // 如果没有下一节点，或下一段不是曲线，就不需要当前节点的 outHandle。
    if (!next || next.segmentType !== 'curve') {
      // 只有自动生成的 outHandle 可以被清除；用户手动拖过的控制柄不覆盖。
      if (node.outHandleAuto !== false) {
        node.outHandle = undefined;
        node.outHandleAuto = true;
      }
      return;
    }

    // 当前曲线段的起点和终点。
    const start = node.anchor;
    const end = next.anchor;

    // previous/following 用来估计当前局部趋势，类似 Catmull-Rom 到 Bezier 的思想。
    const previous = node.segmentType === 'curve' ? nextNodes[index - 1]?.anchor : undefined;
    const following = nextNodes[index + 2]?.segmentType === 'curve' ? nextNodes[index + 2]?.anchor : undefined;

    // 复用已有控制柄 id，避免 React 认为点是全新的。
    const outId = node.outHandle?.id ?? `${node.id}-out`;
    const inId = next.inHandle?.id ?? `${next.id}-in`;

    // 只有两个点时，没有前后趋势可参考，使用专门的初始弧线控制柄。
    if (!previous && !following) {
      const handles = makeTwoPointHandles(start, end, outId, inId);
      // 如果当前节点的出控制柄不是用户手动控制，就设置自动结果。
      if (node.outHandleAuto !== false) {
        node.outHandle = handles.outHandle;
        node.outHandleAuto = true;
      }
      // 如果下一节点的入控制柄不是用户手动控制，就设置自动结果。
      if (next.inHandleAuto !== false) {
        next.inHandle = handles.inHandle;
        next.inHandleAuto = true;
      }
      return;
    }

    // 多点情况下：根据 previous -> end 的方向估计当前点的出控制柄。
    if (node.outHandleAuto !== false) {
      node.outHandle = controlPoint(
        outId,
        start.x + ((following ? end.x : end.x) - (previous?.x ?? start.x)) / 6,
        start.y + ((following ? end.y : end.y) - (previous?.y ?? start.y)) / 6,
      );
      node.outHandleAuto = true;
    }

    // 多点情况下：根据 start -> following 的方向估计下一点的入控制柄。
    if (next.inHandleAuto !== false) {
      next.inHandle = controlPoint(
        inId,
        end.x - ((following?.x ?? end.x) - start.x) / 6,
        end.y - ((following?.y ?? end.y) - start.y) / 6,
      );
      next.inHandleAuto = true;
    }
  });

  // 最后一个节点没有下一段，所以通常不需要 outHandle。
  const last = nextNodes[nextNodes.length - 1];
  if (last?.outHandleAuto !== false) {
    last.outHandle = undefined;
    last.outHandleAuto = true;
  }

  return nextNodes;
};

export const createNode = (
  x: number,
  y: number,
  segmentType: SegmentType,
  previous?: PathNode,
): PathNode => {
  // 每个节点都有自己的唯一 id。
  const id = crypto.randomUUID();

  // anchor 是用户点击的位置。
  const anchor = createPoint(x, y, `${id}-anchor`);

  // 第一个节点没有前一段；直线节点也不需要贝塞尔控制柄。
  if (!previous || segmentType === 'line') {
    return {
      id,
      anchor,
      segmentType,
    };
  }

  // 曲线节点的 inHandle 稍后由 smoothCurveNodes 自动生成。
  return {
    id,
    anchor,
    inHandleAuto: true,
    segmentType,
  };
};

// 用户点击画布时调用：新增一个节点，并重新计算自动平滑控制柄。
export const addNode = (path: CurvePath, x: number, y: number, segmentType: SegmentType): CurvePath => {
  // 复制旧节点，避免直接改原 path。
  const nodes = path.nodes.map(cloneNode);

  // previous 用于判断新节点是否是第一个节点。
  const previous = nodes[nodes.length - 1];

  // 根据点击坐标创建新节点。
  const next = createNode(x, y, segmentType, previous);

  return {
    // 保留原来的颜色、线宽、闭合状态。
    ...path,
    // 将新节点加入节点数组后，重新计算自动平滑控制柄。
    nodes: smoothCurveNodes([...nodes, next]),
  };
};

// 拖动锚点时，锚点和它的控制柄一起平移，保持局部形状不突然变化。
export const moveNodeAnchor = (node: PathNode, x: number, y: number): PathNode => {
  // 计算锚点移动了多少。
  const dx = x - node.anchor.x;
  const dy = y - node.anchor.y;

  // 控制柄跟随锚点做同样的平移。
  const movePoint = (point?: Point) =>
    point ? { ...point, x: point.x + dx, y: point.y + dy } : undefined;

  return {
    ...node,
    anchor: { ...node.anchor, x, y },
    inHandle: movePoint(node.inHandle),
    outHandle: movePoint(node.outHandle),
  };
};

// 更新指定 id 的节点；其他节点保持不变。
export const updateNode = (
  path: CurvePath,
  nodeId: string,
  updater: (node: PathNode) => PathNode,
): CurvePath => ({
  ...path,
  nodes: path.nodes.map((node) => (node.id === nodeId ? updater(node) : node)),
});

// 删除指定 id 的节点。
export const removeNode = (path: CurvePath, nodeId: string): CurvePath => ({
  ...path,
  nodes: path.nodes.filter((node) => node.id !== nodeId),
});
