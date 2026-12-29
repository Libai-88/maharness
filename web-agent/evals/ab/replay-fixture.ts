/** evals/ab/replay-fixture.ts —— 离线回放冒烟夹具（仅用于骨架自测，结果不得当作在线模型成功率）。 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProviderDef } from '../../kernel/types';
import type { TaskPack } from '../tasks/types';

export function abSmokeTask(): TaskPack {
  return {
    id: 'ab-smoke-file',
    name: 'A/B 冒烟：工具落盘校验',
    prompt: '请用 write_file 在工作区创建 out.txt，内容写 42，完成后回复 42。',
    setup(workspace) {
      writeFileSync(join(workspace, 'seed.txt'), 'answer=42\n', 'utf8');
    },
    checks(workspace) {
      const exists = (() => {
        try {
          return readFileSync(join(workspace, 'out.txt'), 'utf8').trim() === '42';
        } catch {
          return false;
        }
      })();
      return [{ name: 'out.txt 真实写入 42', passed: exists }];
    },
  };
}

export function abReplayProvider(): ProviderDef {
  return {
    id: 'ab-replay',
    label: 'A/B Replay Smoke',
    defaultModel: 'replay-fixed-model',
    prices: { in: 1, out: 2 },
    async *chat(messages) {
      const hasToolObservation = messages.some((m) => m.role === 'tool');
      if (!hasToolObservation) {
        yield {
          type: 'tool_call',
          toolCall: {
            id: 'call_write_1',
            type: 'function',
            function: { name: 'write_file', arguments: JSON.stringify({ path: 'out.txt', content: '42' }) },
          },
        };
        yield { type: 'usage', input: 120, output: 30, cachedInput: 20 };
      } else {
        yield { type: 'delta', text: '42' };
        yield { type: 'usage', input: 200, output: 10, cachedInput: 120 };
      }
      yield { type: 'done' };
    },
  };
}

/** 脚本化 Provider：按消息历史中已发生的工具调用推进，用于验证真实任务包的 supplement 与 pauseAfterTurn 驱动。 */
export function abScriptedTaskProvider(kind: 'supplement' | 'pause'): ProviderDef {
  const writeCall = (id: string, path: string, content: string) => ({
    type: 'tool_call' as const,
    toolCall: { id, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path, content }) } },
  });
  return {
    id: 'ab-scripted',
    label: 'A/B Scripted Driver Test',
    defaultModel: 'replay-fixed-model',
    async *chat(messages) {
      const assistantToolCalls = messages.filter((m) => m.role === 'assistant' && m.tool_calls).length;
      function* text(s: string) {
        yield { type: 'delta' as const, text: s };
        yield { type: 'done' as const };
      }
      if (kind === 'supplement') {
        const gotSupplement = messages.some((m) => m.role === 'user' && String(m.content).includes('五条'));
        if (!gotSupplement) {
          // 首轮只写 3 条后尝试直接收工（测试 takeMessages / 续跑兜底两条路径）
          if (assistantToolCalls === 0) yield writeCall('call_p1', 'notes/plan.md', '- 聚焦重点\n- 用数据说话\n- 结论先行\n');
          else yield* text('已写好三条要点。');
        } else if (assistantToolCalls < 2) {
          yield writeCall('call_v2', 'notes/plan-v2.md', '- 一\n- 二\n- 三\n- 四\n- 五\n');
        } else {
          yield* text('已写好五条版本。');
        }
      } else {
        const assistantWritePaths = messages
          .filter((m) => m.role === 'assistant' && m.tool_calls)
          .flatMap((m) => m.tool_calls ?? [])
          .filter((c) => c.function.name === 'write_file')
          .map((c) => {
            try {
              return String(JSON.parse(c.function.arguments).path);
            } catch {
              return '';
            }
          });
        const logWrites = assistantWritePaths.filter((p) => p === 'log.txt').length;
        const hasResultWrite = assistantWritePaths.includes('result.txt');
        const nums = [3, 5, 7, 11, 13];
        if (logWrites < 5) {
          const slice =
            nums
              .slice(0, logWrites + 1)
              .map((n) => `值: ${n}`)
              .join('\n') + '\n';
          yield writeCall(`call_log_${logWrites}`, 'log.txt', slice);
        } else if (!hasResultWrite) {
          yield writeCall('call_result', 'result.txt', '39');
        } else {
          yield* text('已处理完成，总和 39。');
        }
      }
      yield { type: 'usage', input: 100, output: 10 };
      yield { type: 'done' };
    },
  };
}
