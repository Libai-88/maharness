// evals/compaction.ts —— 离线压缩回放的 provider 捕获与 compactFn 接线。
// 把摘要请求与最终任务请求都走同一份 ReplayProvider 录音，并断言「旧段被替换、摘要落盘、关键事实保留」。
import { compactHistory } from '../core/chat/compact';
import { ReplayProvider, type Recording } from '../core/chat/replay-provider';
import type { ChatOptions, LLMChunk, LLMMessage, RunOptions } from '../kernel/plugin-api';
import type { EvalCase } from './manifest';
import { REPLAY_PRICING_USD_PER_MILLION } from './report';

/** 回放 provider 的请求快照：压缩场景需要断言「最终真正发给模型的消息」已去旧留新。 */
export class CapturingReplayProvider extends ReplayProvider {
  readonly requests: LLMMessage[][] = [];
  override async *chat(messages: LLMMessage[], opts: ChatOptions): AsyncIterable<LLMChunk> {
    this.requests.push(messages.map((message) => ({ ...message })));
    yield* super.chat(messages, opts);
  }
}

export function createEvalReplayProvider(requests: EvalCase['requests']): CapturingReplayProvider {
  return new CapturingReplayProvider(
    { version: 1, requests: requests as unknown as Recording['requests'] },
    { prices: { in: REPLAY_PRICING_USD_PER_MILLION.input, out: REPLAY_PRICING_USD_PER_MILLION.output } },
  );
}

function requestText(messages: LLMMessage[]): string {
  return messages
    .map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '')))
    .join('\n');
}

type CompactionRunOptions = Partial<Pick<RunOptions, 'runId' | 'contextWindow' | 'compactFn'>>;

export interface CompactionEvaluator {
  runOptions(runNumber: number): CompactionRunOptions;
  verify(provider: CapturingReplayProvider, failures: string[]): void;
}

export function createCompactionEvaluator(c: EvalCase, provider: CapturingReplayProvider): CompactionEvaluator {
  let calls = 0;
  const modes: string[] = [];
  const compactFn: NonNullable<RunOptions['compactFn']> = async (history, maxTokens, signal, onUsage) => {
    calls++;
    const result = await compactHistory(history, maxTokens ?? 0, {
      provider,
      model: 'replay',
      ...(signal ? { signal } : {}),
      ...(onUsage ? { onUsage } : {}),
    });
    modes.push(result.mode);
    return result.messages;
  };
  return {
    runOptions(runNumber) {
      if (!c.compaction) return {};
      return { runId: `${c.name}-run${runNumber}`, contextWindow: c.compaction.contextWindow, compactFn };
    },
    verify(activeProvider, failures) {
      const expected = c.expect.compaction;
      if (!expected) return;
      verifyCompactionExpectation(expected, { calls, modes }, activeProvider, failures);
    },
  };
}

function verifyCompactionExpectation(
  expected: NonNullable<EvalCase['expect']['compaction']>,
  state: { calls: number; modes: string[] },
  provider: CapturingReplayProvider,
  failures: string[],
): void {
  if (state.calls === 0) failures.push('压缩未触发：compactFn 调用次数为 0');
  if (expected.count !== undefined && state.calls !== expected.count) {
    failures.push(`压缩调用次数：期望 ${expected.count}，实际 ${state.calls}`);
  }
  if (expected.mode && state.modes.some((mode) => mode !== expected.mode)) {
    failures.push(`压缩模式不符：期望 ${expected.mode}，实际 ${state.modes.join(', ') || '无'}`);
  }
  const finalRequest = requestText(provider.requests[provider.requests.length - 1] ?? []);
  for (const fragment of expected.requestContains ?? []) {
    if (!finalRequest.includes(fragment)) failures.push(`压缩后最终请求未包含「${fragment}」`);
  }
  for (const fragment of expected.requestExcludes ?? []) {
    if (finalRequest.includes(fragment)) failures.push(`压缩后最终请求仍包含旧内容「${fragment}」`);
  }
}
