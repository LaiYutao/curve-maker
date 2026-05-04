import { describe, expect, it } from 'vitest';
import { addNode, createInitialPath, pathToD, serializeSvg } from './curve';
import type { CurvePath } from './types';

// 构造一条测试路径：前两点形成贝塞尔曲线，第三点形成直线段。
const path: CurvePath = {
  stroke: '#111111',
  strokeWidth: 3,
  closed: false,
  nodes: [
    {
      id: 'a',
      segmentType: 'curve',
      anchor: { id: 'a-anchor', x: 10, y: 20 },
      outHandle: { id: 'a-out', x: 40, y: 20 },
    },
    {
      id: 'b',
      segmentType: 'curve',
      anchor: { id: 'b-anchor', x: 90, y: 80 },
      inHandle: { id: 'b-in', x: 60, y: 80 },
    },
    {
      id: 'c',
      segmentType: 'line',
      anchor: { id: 'c-anchor', x: 120, y: 40 },
    },
  ],
};

describe('pathToD', () => {
  // 验证结构化路径能被正确转换成 SVG path 的 d 字符串。
  it('serializes curve and line segments', () => {
    expect(pathToD(path)).toBe('M 10 20 C 40 20 60 80 90 80 L 120 40');
  });

  // 闭合路径应该在末尾追加 Z 命令。
  it('closes paths with more than two nodes', () => {
    expect(pathToD({ ...path, closed: true })).toBe('M 10 20 C 40 20 60 80 90 80 L 120 40 Z');
  });
});

describe('addNode', () => {
  // 只有两个点时，也应该生成可见弧线，而不是退化成直线。
  it('creates a visible initial curve between two points', () => {
    const first = addNode(createInitialPath(), 0, 0, 'curve');
    const second = addNode(first, 120, 0, 'curve');

    expect(pathToD(second)).toBe('M 0 0 C 40 28 80 28 120 0');
  });

  // 三个点时，自动平滑算法应该生成两段连接较自然的贝塞尔曲线。
  it('smooths multi-point curves through each anchor', () => {
    const first = addNode(createInitialPath(), 0, 0, 'curve');
    const second = addNode(first, 120, 0, 'curve');
    const third = addNode(second, 120, 120, 'curve');

    expect(pathToD(third)).toBe('M 0 0 C 20 0 100 -20 120 0 C 140 20 120 100 120 120');
  });
});

describe('serializeSvg', () => {
  // 验证导出 SVG 时包含 viewBox 和路径样式。
  it('wraps the path in an svg document', () => {
    expect(serializeSvg(path, 800, 600)).toContain('viewBox="0 0 800 600"');
    expect(serializeSvg(path, 800, 600)).toContain('stroke="#111111"');
  });
});
