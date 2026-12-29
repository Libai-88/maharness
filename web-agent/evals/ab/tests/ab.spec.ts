import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { suiteFingerprint } from '../../loop/report';
import { assertSingleTargetConfig, buildAbReport, summarizeAbArm, type AbArmSample } from '../metrics';
import { abReplayProvider, abScriptedTaskProvider, abSmokeTask } from '../replay-fixture';
import { taskById } from '../../tasks';
import { runAbCase } from '../run-case';
import { runAbSuite } from '../cli';

const root = fileURLToPath(new URL('../../../', import.meta.url));

function fakeSample(over: Partial<AbArmSample> = {}): AbArmSample {
  return {
    arm: 'mainloop',
    task: 'ab-smoke-file',
    model: 'm-1',
    provider: 'p-1',
    passed: true,
    status: 'completed',
    modelCalls: 4,
    turns: 4,
    tokens: { input: 1000, cacheRead: 200, cacheWrite: 50, output: 200 },
    costUsd: 0.02,
    elapsedMs: 2000,
    checks: [{ name: '产物正确', passed: true }],
    toolCalls: ['read_file'],
    approvals: 0,
    answer: 'ok',
    ...over,
  };
}

describe('evals/ab 同模型 A/B 指标与可比性', () => {
  it('summarizeAbArm 正确计算通过率、平均调用轮数、四类 token、成本与耗时', () => {
    const rows = [
      fakeSample(),
      fakeSample({
        passed: false,
        modelCalls: 8,
        tokens: { input: 3000, cacheRead: 0, cacheWrite: 0, output: 400 },
        costUsd: 0.04,
        elapsedMs: 4000,
      }),
    ];
    const s = summarizeAbArm(rows);
    assert.equal(s.passRate, 0.5);
    assert.equal(s.avgModelCalls, 6);
    assert.deepEqual(s.avgTokens, { input: 2000, cacheRead: 100, cacheWrite: 25, output: 300 });
    assert.equal(s.totalTokens.cacheWrite, 50);
    assert.equal(s.totalCostUsd, 0.06);
    assert.equal(s.avgElapsedMs, 3000);
  });

  it('assertSingleTargetConfig 复用 targets 门禁拒绝 maxCalls/timeoutMs/checks 覆盖字段', () => {
    const base = { id: 't1', provider: 'openai', model: 'm-1', baseUrl: 'https://api.example.com/v1', apiKey: 'k' };
    for (const bad of [{ maxCalls: 100 }, { timeoutMs: 999999 }, { checks: [] }]) {
      assert.throws(() => assertSingleTargetConfig({ ...base, ...bad }), /不允许出现/);
    }
    const ok = assertSingleTargetConfig(base);
    assert.equal(ok.model, 'm-1');
  });

  it('buildAbReport 完整矩阵可比且指纹与 eval:loop 同源；缺轮次或检查目录不一致则判不可比', () => {
    const tasks = [abSmokeTask()];
    const aSample = fakeSample({ arm: 'mainloop' });
    const bSample = fakeSample({ arm: 'reference' });
    const complete = [aSample, bSample];
    const report = buildAbReport({
      tasks,
      samples: complete,
      provider: 'p-1',
      model: 'm-1',
      repeat: 1,
      maxCalls: 16,
      caseTimeoutMs: 120000,
      agentMode: 'standard',
      mode: 'online',
      now: new Date('2026-12-29T00:00:00Z'),
    });
    assert.equal(report.comparable, true);
    assert.equal(report.suiteFingerprint, suiteFingerprint(tasks, 1, 16, 120000, 'standard'));

    const missing = buildAbReport({
      tasks,
      samples: [aSample],
      provider: 'p-1',
      model: 'm-1',
      repeat: 1,
      maxCalls: 16,
      caseTimeoutMs: 120000,
      agentMode: 'standard',
      mode: 'online',
    });
    assert.equal(missing.comparable, false);
    assert.ok(missing.issues.length > 0);

    const drifted = buildAbReport({
      tasks,
      samples: [aSample, fakeSample({ arm: 'reference', checks: [{ name: '另一套判据', passed: true }] })],
      provider: 'p-1',
      model: 'm-1',
      repeat: 1,
      maxCalls: 16,
      caseTimeoutMs: 120000,
      agentMode: 'standard',
      mode: 'online',
    });
    assert.equal(drifted.comparable, false);
  });

  it('端到端 A/B：同一 mock 模型下 mainloop 与 reference 均真实调用工具落盘并产出可比报告与 JSONL 轨迹', async () => {
    const target = assertSingleTargetConfig({
      id: 't',
      provider: 'ab-replay',
      model: 'replay-fixed-model',
      baseUrl: 'https://localhost.invalid/v1',
      apiKey: 'k',
    });
    for (const arm of ['mainloop', 'reference'] as const) {
      const dir = mkdtempSync(join(tmpdir(), `mh-ab-test-${arm}-`));
      try {
        const { sample } = await runAbCase({
          root,
          target,
          arm,
          task: abSmokeTask(),
          maxCalls: 8,
          caseTimeoutMs: 60_000,
          agentMode: 'standard',
          dir,
          providerFactory: abReplayProvider,
        });
        assert.equal(sample.passed, true, `${arm} 应完成工具落盘：${JSON.stringify(sample.checks)} ${sample.error ?? ''}`);
        assert.ok(sample.toolCalls.includes('write_file'), `${arm} 应真实调用 write_file`);
        assert.equal(sample.modelCalls, 2);
        assert.equal(sample.tokens.input, 320);
        assert.equal(sample.tokens.cacheRead, 140);
      } finally {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    }

    const outDir = join(mkdtempSync(join(tmpdir(), 'mh-ab-cli-')), 'report');
    try {
      const { report } = await runAbSuite({ argv: ['--replay'], outputDir: outDir, log: () => {} });
      assert.equal(report.comparable, true);
      assert.equal(report.arms.mainloop.passRate, 1);
      assert.equal(report.arms.reference.passRate, 1);
      assert.ok(existsSync(join(outDir, 'report.json')));
      assert.ok(existsSync(join(outDir, 'summary.md')));
      const traces = readdirSync(join(outDir, 'traces')).filter((f) => f.endsWith('.jsonl'));
      assert.equal(traces.length, 2);
      const firstTrace = traces[0];
      assert.ok(firstTrace);
      const first = readFileSync(join(outDir, 'traces', firstTrace), 'utf8')
        .trim()
        .split('\n');
      assert.ok(first.length > 3, '原始轨迹 JSONL 应记录完整事件流');
      for (const line of first) JSON.parse(line);
    } finally {
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5 });
      rmSync(join(outDir, '..'), { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('真实任务包 change-request（supplement 中途改需求）两臂均收到补充要求并公平通过', async () => {
    const task = taskById('change-request');
    assert.ok(task, 'change-request 任务包存在');
    const target = assertSingleTargetConfig({
      id: 't',
      provider: 'ab-scripted',
      model: 'replay-fixed-model',
      baseUrl: 'https://localhost.invalid/v1',
      apiKey: 'k',
    });
    for (const arm of ['mainloop', 'reference'] as const) {
      const dir = mkdtempSync(join(tmpdir(), `mh-ab-supp-${arm}-`));
      try {
        const { sample, trace } = await runAbCase({
          root,
          target,
          arm,
          task,
          maxCalls: 8,
          caseTimeoutMs: 30_000,
          agentMode: 'standard',
          dir,
          providerFactory: () => abScriptedTaskProvider('supplement'),
        });
        assert.equal(sample.passed, true, `${arm} supplement 应通过：${JSON.stringify(sample.checks)} ${sample.error ?? ''}`);
        const delivered =
          trace.some((e) => typeof e.abMeta === 'string' && e.abMeta.includes('supplement delivered')) ||
          trace.some((e) => e.type === 'delta');
        assert.ok(delivered);
      } finally {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });

  it('真实任务包 interrupt-resume（pauseAfterTurn 干净暂停后新实例恢复）两臂均恰好恢复 1 次且不重复写入', async () => {
    const task = taskById('interrupt-resume');
    assert.ok(task, 'interrupt-resume 任务包存在');
    const target = assertSingleTargetConfig({
      id: 't',
      provider: 'ab-scripted',
      model: 'replay-fixed-model',
      baseUrl: 'https://localhost.invalid/v1',
      apiKey: 'k',
    });
    for (const arm of ['mainloop', 'reference'] as const) {
      const dir = mkdtempSync(join(tmpdir(), `mh-ab-pause-${arm}-`));
      try {
        const { sample, trace } = await runAbCase({
          root,
          target,
          arm,
          task,
          maxCalls: 12,
          caseTimeoutMs: 30_000,
          agentMode: 'standard',
          dir,
          providerFactory: () => abScriptedTaskProvider('pause'),
        });
        assert.equal(
          sample.passed,
          true,
          `${arm} pause/resume 应通过：${JSON.stringify(sample.checks)} status=${sample.status} err=${sample.error ?? ''}`,
        );
        assert.equal(sample.resumes, 1, `${arm} 应恰好恢复 1 次`);
        assert.ok(
          trace.some((e) => e.abPauseResume),
          `${arm} 轨迹应记录 abPauseResume 证据`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });
});
