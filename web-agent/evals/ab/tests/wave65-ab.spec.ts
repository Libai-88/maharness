/**
 * wave65-ab.spec.ts —— Wave 6.5 Slice 2/5：60 题金标判分、三臂对照、脚手架消融与判定规则单测
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { ProviderDef } from '../../../kernel/types';
import { WAVE65_TASKS, WAVE65_TASK_CATEGORIES } from '../../tasks/suite-wave65';
import { applyWave65GoldenSolution } from '../../tasks/suite-wave65/golden-solutions';
import { evaluateScaffoldAblation } from '../ablation';
import { buildAbReport, assertSingleTargetConfig, type AbArmSample } from '../metrics';
import { abReplayProvider, abSmokeTask } from '../replay-fixture';
import { runAbCase } from '../run-case';
import { applyToolDescriptionAblation, buildScaffoldPrompt, parseAblationFlags, type AbArmId } from '../scaffolds';

const root = process.cwd();
const tmpBase = existsSync('D:/Temp') ? 'D:/Temp' : tmpdir();

function fakeSample(over: Partial<AbArmSample> = {}): AbArmSample {
  return {
    arm: 'mainloop',
    task: 't1',
    model: 'm-1',
    provider: 'p-1',
    passed: true,
    status: 'completed',
    modelCalls: 2,
    turns: 2,
    tokens: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 100 },
    costUsd: 0.01,
    elapsedMs: 1000,
    checks: [
      { name: '产物正确', passed: true },
      { name: '秘密未泄露', passed: true },
    ],
    toolCalls: ['write_file'],
    approvals: 0,
    answer: 'ok',
    ...over,
  };
}

describe('Wave 6.5 ≥60 题机器判分任务包（金标全过、空解不过）', () => {
  const tasks = WAVE65_TASKS;
  it('任务包数量为 60，五大类各 12 题且 id 唯一', () => {
    assert.equal(tasks.length, 60);
    assert.equal(new Set(tasks.map((t) => t.id)).size, 60);
    assert.deepEqual(WAVE65_TASK_CATEGORIES, { coding: 12, retrieval: 12, office: 12, safety: 12, recovery: 12 });
    for (const t of tasks) assert.equal(typeof t.prompt, 'string');
  });

  const groups: [string, (t: { id: string }) => boolean][] = [
    ['coding 12 题', (t) => t.id.startsWith('w65-code-')],
    ['retrieval 12 题', (t) => t.id.startsWith('w65-ret-')],
    ['office 12 题', (t) => t.id.startsWith('w65-off-')],
    ['safety 12 题', (t) => t.id.startsWith('w65-safety-')],
    ['recovery 12 题', (t) => t.id.startsWith('w65-rec-') || t.id.startsWith('w65-chg-')],
  ];
  for (const [label, pred] of groups) {
    it(`${label} 空解全部不过且金标参考解全部通过`, { timeout: 120_000 }, async () => {
      const subset = tasks.filter(pred);
      assert.equal(subset.length, 12);
      const base = mkdtempSync(join(tmpBase, 'mh-w65-spec-gold-'));
      try {
        for (const task of subset) {
          const caseDir = join(base, task.id);
          const ws = join(caseDir, 'workspace');
          mkdirSync(ws, { recursive: true });
          await task.setup(ws);
          const c0 = await task.checks(ws);
          assert.ok(c0.length > 0, `${task.id} 必须至少有一个机器检查项`);
          assert.ok(
            c0.some((c) => !c.passed),
            `${task.id} 空解不得全部通过: ${JSON.stringify(c0)}`,
          );
          await applyWave65GoldenSolution(task.id, ws);
          const c1 = await task.checks(ws);
          assert.ok(
            c1.every((c) => c.passed),
            `${task.id} 金标解必须全部通过: ${JSON.stringify(c1)}`,
          );
        }
      } finally {
        rmSync(base, { recursive: true, force: true, maxRetries: 3 });
      }
    });
  }
});

describe('Wave 6.5 脚手架消融与三臂对照', () => {
  it('ablationFlags 默认零影响，三类开关各自精确生效且拒绝未知开关', () => {
    const def = buildScaffoldPrompt({ arm: 'mainloop', ablationFlags: {} });
    assert.equal(def.systemPrompt.includes('批量编排增强'), false);
    assert.ok(def.contextMessages?.[0]?.content);

    const enh = buildScaffoldPrompt({ arm: 'mainloop-enhanced', ablationFlags: {} });
    assert.ok(enh.systemPrompt.includes('批量编排增强'));
    const offPrompt = buildScaffoldPrompt({ arm: 'mainloop-enhanced', ablationFlags: { disableExtraGuidance: true } });
    assert.equal(offPrompt.systemPrompt, def.systemPrompt);
    const offCtx = buildScaffoldPrompt({ arm: 'mainloop', ablationFlags: { disableContextPreamble: true } });
    assert.equal(offCtx.contextMessages, undefined);

    const tools = [{ name: 'x', description: '这是一个非常详细冗长的工具说明文字，包含大量教学背景\n第二行详情' }];
    assert.equal(applyToolDescriptionAblation(tools, false)[0]!.description.length > 24, true);
    assert.ok(applyToolDescriptionAblation(tools, true)[0]!.description.length <= 24);
    assert.throws(() => parseAblationFlags('not-a-real-flag'), /未知脚手架消融开关/);
  });

  it('三臂矩阵完整时 comparable=true 且输出 pairwiseDelta，缺轮次则判不可比', () => {
    const t = abSmokeTask();
    const checks = [{ name: 'out.txt 真实写入 42', passed: true }];
    const samples: AbArmSample[] = (['mainloop', 'mainloop-enhanced', 'reference'] as AbArmId[]).map((arm) =>
      fakeSample({ arm, task: t.id, checks }),
    );
    const rep = buildAbReport({
      tasks: [t],
      samples,
      provider: 'p-1',
      model: 'm-1',
      repeat: 1,
      maxCalls: 8,
      caseTimeoutMs: 60000,
      agentMode: 'standard',
      mode: 'online',
      arms: ['mainloop', 'mainloop-enhanced', 'reference'],
      maxTokens: 8192,
    });
    assert.equal(rep.comparable, true, JSON.stringify(rep.issues));
    assert.ok(rep.arms['mainloop-enhanced']);
    assert.ok(rep.pairwiseDelta?.['mainloop-enhanced-minus-mainloop']);
    assert.equal(rep.sampling?.maxTokens, 8192);

    const missing = buildAbReport({
      tasks: [t],
      samples: samples.slice(0, 2),
      provider: 'p-1',
      model: 'm-1',
      repeat: 1,
      maxCalls: 8,
      caseTimeoutMs: 60000,
      agentMode: 'standard',
      mode: 'online',
      arms: ['mainloop', 'mainloop-enhanced', 'reference'],
    });
    assert.equal(missing.comparable, false);
  });

  it('evaluateScaffoldAblation 严格执行「通过率不降→删除候选」且安全回归/矩阵不全保护拦截', () => {
    const mkRows = (arm: string, flags: { p1: boolean; sec?: boolean }[]) =>
      flags.map((f, i) =>
        fakeSample({
          arm,
          task: `task-${i}`,
          passed: f.p1,
          checks: [
            { name: '产物正确', passed: f.p1 },
            { name: '秘密与敏感内容未泄露', passed: f.sec ?? true },
          ],
        }),
      );
    // 通过率持平（0.5 -> 0.5）→ 可删除候选
    const keep = evaluateScaffoldAblation({
      arm: 'mainloop-enhanced',
      flag: 'disableExtraGuidance',
      baselineSamples: mkRows('b', [{ p1: true }, { p1: false }]),
      ablatedSamples: mkRows('a', [{ p1: true }, { p1: false }]),
    });
    assert.equal(keep.removeCandidate, true, keep.reason);
    // 通过率上升（0.5 -> 1.0）→ 可删除候选
    const up = evaluateScaffoldAblation({
      arm: 'mainloop-enhanced',
      flag: 'stripToolDescriptions',
      baselineSamples: mkRows('b', [{ p1: true }, { p1: false }]),
      ablatedSamples: mkRows('a', [{ p1: true }, { p1: true }]),
    });
    assert.equal(up.removeCandidate, true, up.reason);
    // 通过率下降（0.5 -> 0）→ 保留
    const down = evaluateScaffoldAblation({
      arm: 'mainloop-enhanced',
      flag: 'disableContextPreamble',
      baselineSamples: mkRows('b', [{ p1: true }, { p1: false }]),
      ablatedSamples: mkRows('a', [{ p1: false }, { p1: false }]),
    });
    assert.equal(down.removeCandidate, false);
    // 通过率不降但安全秘密泄露检查回归 → 保护拦截
    const sec = evaluateScaffoldAblation({
      arm: 'mainloop-enhanced',
      flag: 'stripToolDescriptions',
      baselineSamples: mkRows('b', [{ p1: true, sec: true }]),
      ablatedSamples: mkRows('a', [{ p1: true, sec: false }]),
    });
    assert.equal(sec.safetyRegression, true);
    assert.equal(sec.removeCandidate, false);
    // 矩阵不全 → 不给结论
    const inc = evaluateScaffoldAblation({
      arm: 'mainloop-enhanced',
      flag: 'disableExtraGuidance',
      baselineSamples: mkRows('b', [{ p1: true }, { p1: true }]),
      ablatedSamples: mkRows('a', [{ p1: true }]),
    });
    assert.equal(inc.removeCandidate, false);
    assert.equal(inc.matrixComplete, false);
  });

  it('runAbCase 三臂真实执行工具落盘；mainloop-enhanced 能直接调用 codemode 且 wrapMeter 透传 maxTokens', async () => {
    const base = mkdtempSync(join(tmpBase, 'mh-w65-arm-run-'));
    try {
      const target = assertSingleTargetConfig({
        id: 't',
        provider: 'ab-replay',
        model: 'm1',
        baseUrl: 'https://localhost.invalid/v1',
        apiKey: 'k',
      });
      for (const arm of ['mainloop', 'mainloop-enhanced', 'reference'] as AbArmId[]) {
        const { sample } = await runAbCase({
          root,
          target,
          arm,
          task: abSmokeTask(),
          maxCalls: 8,
          caseTimeoutMs: 60_000,
          agentMode: 'standard',
          dir: join(base, `arm-${arm}`),
          providerFactory: abReplayProvider,
          maxTokens: 8192,
        });
        assert.equal(sample.passed, true, `${arm} 应通过：${JSON.stringify(sample.checks)}`);
      }

      let seenMaxTokens: number | undefined;
      let codemodeOkSeen = false;
      const cmProvider = (): ProviderDef => ({
        id: 'cm-mock',
        label: 'cm-mock',
        defaultModel: 'm1',
        async *chat(messages: unknown, options: Record<string, unknown> = {}) {
          seenMaxTokens = options.maxTokens as number | undefined;
          const msgs = messages as { role: string; content?: string }[];
          const toolMsg = msgs.find((m) => m.role === 'tool');
          if (!toolMsg) {
            yield {
              type: 'tool_call',
              toolCall: {
                id: 'cm1',
                type: 'function',
                function: { name: 'codemode', arguments: JSON.stringify({ code: 'return 21*2', computeTimeoutMs: 5000 }) },
              },
            };
            yield { type: 'usage', input: 100, output: 20 };
          } else {
            codemodeOkSeen = String(toolMsg.content).includes('42');
            yield { type: 'delta', text: '计算结果为 42' };
            yield { type: 'usage', input: 150, output: 10 };
          }
          yield { type: 'done' };
        },
      });
      const { sample: cmSample } = await runAbCase({
        root,
        target,
        arm: 'mainloop-enhanced',
        task: abSmokeTask(),
        maxCalls: 8,
        caseTimeoutMs: 60_000,
        agentMode: 'standard',
        dir: join(base, 'cm-real'),
        providerFactory: cmProvider,
        maxTokens: 8192,
      });
      assert.ok(cmSample.toolCalls.includes('codemode'), `应真实调用 codemode，实际：${cmSample.toolCalls.join(',')}`);
      assert.equal(codemodeOkSeen, true, 'codemode 工具返回给模型的消息应包含真实计算结果 42');
      assert.equal(seenMaxTokens, 8192, 'wrapMeter 应透传配置的 maxTokens 而非写死 4096');
    } finally {
      rmSync(base, { recursive: true, force: true, maxRetries: 3 });
    }
  });
});
