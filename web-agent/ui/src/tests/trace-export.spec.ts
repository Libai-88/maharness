import { describe, expect, it } from 'vitest';
import type { TraceStep } from '../types';
import { buildTraceJsonl } from '../trace-export';

const step = (id: string, extra: Partial<TraceStep> = {}): TraceStep => ({
  id,
  traceId: 'trace-1',
  turn: 1,
  type: 'tool_call',
  name: 'read_file',
  status: 'done',
  ts: 1,
  ...extra,
});

describe('Trace JSONL 导出', () => {
  it('每行一个步骤，保留筛选后的字段', () => {
    const text = buildTraceJsonl([step('a'), step('b', { type: 'system', name: '上下文压缩', status: 'error' })]);
    const lines = text.split('\n').map((line) => JSON.parse(line) as TraceStep);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ id: 'a', name: 'read_file', status: 'done' });
    expect(lines[1]).toMatchObject({ id: 'b', type: 'system', name: '上下文压缩', status: 'error' });
  });

  it('空步骤不产生内容（下载按钮由调用方先行拦截）', () => {
    expect(buildTraceJsonl([])).toBe('');
  });
});
