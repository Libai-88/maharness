import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatHandlers } from '../api';
import { subscribeRun } from '../run-api';

interface FixtureFrame {
  id: number;
  event: string;
  data: Record<string, unknown>;
}

const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '..', 'contracts', 'fixtures', 'agent-protocol-v1.json'), 'utf8')) as {
  runId: string;
  sessionId: string;
  frames: FixtureFrame[];
  terminalRun: Record<string, unknown>;
};

function sse(body: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('共享协议 fixture（UI 侧）', () => {
  it('与 SDK 同一份 SSE 帧：审批回调带 token/元信息，done 内容与终态一致', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/events')) {
          return sse(fixture.frames.map((f) => `id: ${f.id}\nevent: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`).join(''));
        }
        return new Response(JSON.stringify(fixture.terminalRun), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const approvals: unknown[][] = [];
    const done: unknown[] = [];
    const verified: unknown[] = [];
    let ended = 0;
    await subscribeRun(fixture.runId, {
      onApprovalRequired: (...args) => approvals.push(args),
      onTaskVerified: (objective) => verified.push(objective),
      onDone: (payload) => done.push(payload),
      onEnd: () => {
        ended++;
      },
    } as Partial<ChatHandlers>);

    const approvalFrame = fixture.frames.find((f) => f.event === 'approval_required')!;
    expect(approvals).toEqual([
      [
        approvalFrame.data.approvalId,
        approvalFrame.data.name,
        approvalFrame.data.summary,
        approvalFrame.data.approvalToken,
        {
          runId: approvalFrame.data.runId,
          parentRunId: undefined,
          approvalSource: undefined,
          createdAt: approvalFrame.data.createdAt,
        },
      ],
    ]);
    expect(verified).toEqual(['更新 README']);
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject(fixture.frames[fixture.frames.length - 1].data);
    expect(ended).toBe(1);
  });
});
