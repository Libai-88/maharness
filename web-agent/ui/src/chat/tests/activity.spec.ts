import { describe, expect, it } from 'vitest';
import { argsSummary, summarizeActivity, toolCategory } from '../activity';
import type { ChatPart } from '../model';

const tool = (id: string, name: string, patch: Record<string, unknown> = {}): ChatPart =>
  ({ kind: 'tool', id, tool: { id, name, status: 'done', ...patch } }) as ChatPart;

describe('summarizeActivity', () => {
  it('少于 3 步不折叠；3 步及以上折叠为摘要', () => {
    const two = summarizeActivity([tool('t1', 'read_file'), { kind: 'reasoning', id: 'r1', text: 'x', streaming: false }], {
      streaming: false,
      hasFinalText: true,
    });
    expect(two.steps).toBe(2);
    expect(two.shouldFold).toBe(false);

    const three = summarizeActivity(
      [
        { kind: 'narration', id: 'n1', paragraphs: ['先看文件'], streaming: false },
        tool('t1', 'read_file', { args: { path: 'a.md' }, durationMs: 200 }),
        tool('t2', 'powershell_execute', { args: { command: 'dir' }, durationMs: 300 }),
      ],
      { streaming: false, hasFinalText: true },
    );
    expect(three.steps).toBe(3);
    expect(three.toolCount).toBe(2);
    expect(three.shouldFold).toBe(true);
    expect(three.defaultExpanded).toBe(false);
    expect(three.categories).toEqual([
      { label: '文件', count: 1 },
      { label: '命令', count: 1 },
    ]);
    expect(three.durationMs).toBe(500);
    expect(three.detail).toContain('工具耗时 500ms');
  });

  it('流式运行时给出当前最新步骤，且不编造耗时', () => {
    const summary = summarizeActivity(
      [
        tool('t1', 'read_file', { args: { path: 'notes.md' }, durationMs: undefined }),
        tool('t2', 'write_file', { status: 'running', args: { path: 'out.md' } }),
      ],
      { streaming: true, hasFinalText: false },
    );
    expect(summary.shouldFold).toBe(false);
    expect(summary.latest).toMatchObject({ status: 'running' });
    expect(summary.latest?.title).toContain('out.md');
    expect(summary.detail).not.toContain('工具耗时');
    expect(summary.headline).toContain('已进行 2 步');
  });

  it('失败、停止、验收非通过或完成但无正文时默认展开', () => {
    const parts = [tool('t1', 'read_file'), tool('t2', 'glob'), tool('t3', 'grep')];
    expect(summarizeActivity(parts, { streaming: false, hasFinalText: true }).defaultExpanded).toBe(false);
    expect(summarizeActivity(parts, { streaming: false, hasFinalText: false }).defaultExpanded).toBe(true);
    expect(summarizeActivity(parts, { streaming: false, hasFinalText: true, verificationStatus: 'partial' }).defaultExpanded).toBe(true);
    expect(
      summarizeActivity([tool('t1', 'read_file', { ok: false, status: 'error' }), tool('t2', 'glob'), tool('t3', 'grep')], {
        streaming: false,
        hasFinalText: true,
      }).failedCount,
    ).toBe(1);
  });

  it('工具分类兜底与参数摘要', () => {
    expect(toolCategory('web_search')).toBe('联网');
    expect(toolCategory('run_parallel')).toBe('协作');
    expect(toolCategory('present_view')).toBe('展示');
    expect(toolCategory('todo_write')).toBe('其他');
    expect(argsSummary({ path: 'docs/a.md', query: 'x' })).toBe('docs/a.md');
    expect(argsSummary({ x: 1 }).length).toBeGreaterThan(0);
  });
});
