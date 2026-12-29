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
