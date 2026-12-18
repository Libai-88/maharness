import { describe, expect, it } from 'vitest';
import type { TraceStep } from '../../types';
import { fmtCount, fmtMs, stepTitle, typeMeta } from './trace-format';
import { cacheReadout, costReadout, stepBreakdown, stepElapsed, traceScale } from './trace-metrics';
import { flattenTrace, hasStepDetails, maxElapsed, traceTree } from './trace-tree';

function step(patch: Partial<TraceStep> & { id: string }): TraceStep {
  return {
    traceId: 't1',
    turn: 1,
    type: 'tool_call',
    status: 'done',
    ts: 1_000,
    ...patch,
  };
}

describe('走纸带纯函数', () => {
  it('类型字标保留旧徽标文案，未知类型退回大写并归入系统色组', () => {
    expect(typeMeta('llm_call')).toEqual({ label: 'LLM', tone: 'llm' });
    expect(typeMeta('tool_call')).toEqual({ label: 'TOOL', tone: 'tool' });
    expect(typeMeta('cache_hit')).toEqual({ label: 'CACHE', tone: 'cache' });
    expect(typeMeta('user_msg')).toEqual({ label: 'USER', tone: 'user' });
    expect(typeMeta('system')).toEqual({ label: 'SYS', tone: 'sys' });
    expect(typeMeta('custom_kind')).toEqual({ label: 'CUSTOM_KIND', tone: 'sys' });
  });

  it('步骤标题与步骤名映射逐字一致', () => {
    expect(stepTitle(step({ id: 'a', type: 'tool_call', name: 'run_subagent' }))).toBe('找了个帮手');
    expect(stepTitle(step({ id: 'b', type: 'system', name: 'model-route' }))).toBe('挑了条更合适的线路');
    expect(stepTitle(step({ id: 'c', type: 'system', name: '上下文压缩' }))).toBe('上下文压缩');
    expect(stepTitle(step({ id: 'd', type: 'llm_call', name: '成稿答复' }))).toBe('成稿答复');
    expect(stepTitle(step({ id: 'e', type: 'system' }))).toBe('步骤');
  });

  it('耗时格式与千分位', () => {
    expect(fmtMs(undefined)).toBe('—');
    expect(fmtMs(42)).toBe('42ms');
    expect(fmtMs(1840)).toBe('1.8s');
    expect(fmtCount(12400)).toBe('12,400');
    expect(fmtCount(0)).toBe('0');
  });

  it('耗时刻度按对数给出：最慢占满、0ms 给细刻度、缺耗时不给', () => {
    expect(traceScale(undefined, 1840)).toBe(0);
    expect(traceScale(1840, 1840)).toBe(1);
    expect(traceScale(1840, 0)).toBe(0);
    expect(traceScale(0, 1840)).toBe(0.05);
    expect(traceScale(1, 1840)).toBeCloseTo(Math.log(2) / Math.log(1841), 6);
    const slow = traceScale(1840, 1840);
    const mid = traceScale(620, 1840);
    const fast = traceScale(14, 1840);
    expect(slow).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(fast);
    expect(mid).toBeLessThan(1);
  });

  it('运行中的步骤按 now − ts 实时计时，其余取 durationMs', () => {
    const running = step({ id: 'r', status: 'running', ts: 5_000 });
    expect(stepElapsed(running, 8_400)).toBe(3_400);
    expect(stepElapsed(running, 4_000)).toBe(0);
    expect(stepElapsed(step({ id: 'd', durationMs: 86 }), 99_999)).toBe(86);
    expect(stepElapsed(step({ id: 'n' }), 99_999)).toBeUndefined();
  });

  it('步骤构成只来自真实计数，其余钳到非负且三段之和等于总数', () => {
    expect(stepBreakdown({ steps: 9, llmCalls: 3, toolCalls: 3 })).toEqual({ total: 9, llm: 3, tool: 3, rest: 3 });
    expect(stepBreakdown({ steps: 5, llmCalls: 4, toolCalls: 4 })).toEqual({ total: 5, llm: 4, tool: 1, rest: 0 });
    expect(stepBreakdown({ steps: 0, llmCalls: 3, toolCalls: 2 })).toEqual({ total: 0, llm: 0, tool: 0, rest: 0 });
    expect(stepBreakdown(undefined)).toEqual({ total: 0, llm: 0, tool: 0, rest: 0 });
  });

  it('缓存读数：有 L3 真实反馈用真实值，否则退回估算并保留原文说明', () => {
    const real = cacheReadout({
      trace: { llmCalls: 3, cacheHits: 2 },
      cache: { l1Hits: 3, l2Hits: 2, l3RealTokens: 12400, l3RealMissTokens: 3100 },
    });
    expect(real).toEqual({
      rate: 80,
      isReal: true,
      note: 'L3 真实命中 12,400 tok · L1 3 · L2 2',
      parts: ['L3 真实命中 12,400 tok', 'L1 3', 'L2 2'],
    });

    const estimated = cacheReadout({ trace: { llmCalls: 6, cacheHits: 2 }, cache: { l1Hits: 1, l2Hits: 0 } });
    expect(estimated.rate).toBe(25);
    expect(estimated.isReal).toBe(false);
    expect(estimated.note).toBe('无 provider 命中反馈 · L1 1 · L2 0');
    expect(estimated.parts).toEqual(['无 provider 命中反馈', 'L1 1', 'L2 0']);

    expect(cacheReadout({ trace: {}, cache: {} })).toEqual({
      rate: 0,
      isReal: false,
      note: '无 provider 命中反馈 · L1 0 · L2 0',
      parts: ['无 provider 命中反馈', 'L1 0', 'L2 0'],
    });
  });

  it('成本读数保留三位小数与输入输出计数', () => {
    expect(costReadout({ totalCost: 0.0186, totalTokensIn: 6780, totalTokensOut: 572 })).toEqual({
      cost: '$0.019',
      note: '输入 6,780 · 输出 572',
      parts: ['输入 6,780', '输出 572'],
    });
    expect(costReadout(undefined)).toEqual({ cost: '$0.000', note: '输入 0 · 输出 0', parts: ['输入 0', '输出 0'] });
  });

  it('步骤树：倒序渲染根与子级、父折叠时整串收起、孤儿 depth=1', () => {
    const steps = [
      step({ id: 'root1', type: 'tool_call', name: 'run_subagent' }),
      step({ id: 'child1', type: 'tool_call', name: 'read_file', parentId: 'root1' }),
      step({ id: 'child2', type: 'llm_call', name: '子任务-汇总', parentId: 'root1' }),
      step({ id: 'orphan', type: 'tool_call', name: 'edit_file', parentId: 'missing-parent' }),
      step({ id: 'root2', type: 'llm_call', name: '成稿答复' }),
    ];
    const tree = traceTree(steps, '');
    expect(tree.orphans.map((s) => s.id)).toEqual(['orphan']);
    const rows = flattenTrace(tree, {});
    expect(rows.map((r) => `${r.key}:${r.depth}:${r.hasChildren}`)).toEqual([
      'root2:0:false',
      'root1:0:true',
      'child2:1:false',
      'child1:1:false',
      'orphan-orphan:1:false',
    ]);
    const folded = flattenTrace(tree, { root1: true });
    expect(folded.map((r) => r.key)).toEqual(['root2', 'root1', 'orphan-orphan']);
    // 孤儿即使有折叠记录也照常显示
    expect(flattenTrace(tree, { orphan: true }).map((r) => r.key)).toContain('orphan-orphan');
  });

  it('筛选时扁平列出、不挂父子、没有孤儿', () => {
    const steps = [
      step({ id: 'p', type: 'tool_call', name: 'run_subagent' }),
      step({ id: 'c', type: 'tool_call', name: 'read_file', parentId: 'p' }),
      step({ id: 'l', type: 'llm_call', name: '成稿答复' }),
    ];
    const tree = traceTree(steps, 'tool_call');
    expect(tree.visible.map((s) => s.id)).toEqual(['p', 'c']);
    expect(tree.roots.map((s) => s.id)).toEqual(['p', 'c']);
    expect(tree.orphans).toEqual([]);
    expect(flattenTrace(tree, {}).map((r) => `${r.key}:${r.depth}`)).toEqual(['c:0', 'p:0']);
  });

  it('本屏最大耗时只看可见行，运行中按实时耗时参与比较', () => {
    const steps = [step({ id: 'a', durationMs: 86 }), step({ id: 'b', durationMs: 1840 }), step({ id: 'r', status: 'running', ts: 1_000 })];
    const tree = traceTree(steps, '');
    expect(maxElapsed(flattenTrace(tree, {}), 1_900)).toBe(1840);
    expect(maxElapsed(flattenTrace(tree, {}), 5_000)).toBe(4_000);
  });

  it('可展开详情与原实现同一组字段', () => {
    expect(hasStepDetails(step({ id: 'a' }))).toBe(false);
    expect(hasStepDetails(step({ id: 'b', tokensIn: 10 }))).toBe(true);
    expect(hasStepDetails(step({ id: 'c', cost: 0.01 }))).toBe(true);
    expect(hasStepDetails(step({ id: 'd', toolVersion: '1.4.0' }))).toBe(true);
    expect(hasStepDetails(step({ id: 'e', error: '文件不存在：missing.txt' }))).toBe(true);
    expect(hasStepDetails(step({ id: 'f', outputSummary: '读完了' }))).toBe(true);
  });
});
