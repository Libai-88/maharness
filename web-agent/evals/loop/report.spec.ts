import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TaskPack } from '../tasks/types';
import type { EvalTarget } from './targets';
import { buildReport, taskFingerprint, writeSummary } from './report';
import type { Sample } from './harness';

const task: TaskPack = {
  id: 'edit-verify',
  name: '读改自检',
  prompt: '修改 notes.txt 并核对',
  setup() {},
  checks() {
    return [{ name: '产物正确', passed: true }];
  },
};

const targets: [EvalTarget, EvalTarget] = [
  {
    id: 'provider-a:strong',
    label: 'strong',
    provider: 'provider-a',
    baseUrl: 'https://a.example/v1',
    apiKey: 'secret-a',
    model: 'strong-model',
    protocol: 'openai',
  },
  {
    id: 'provider-b:small',
    label: 'small',
    provider: 'provider-b',
    baseUrl: 'https://b.example/v1',
    apiKey: 'secret-b',
    model: 'small-model',
    protocol: 'openai',
  },
];

function sample(target: EvalTarget, overrides: Partial<Sample> = {}): Sample {
  return {
    target: target.id,
    provider: target.provider,
    model: target.model,
    task: task.id,
    passed: true,
    status: 'completed',
    calls: 3,
    turns: 2,
    elapsedMs: 100,
    paused: false,
    supplemented: false,
    checks: [
      { name: '任务跑到终态', passed: true },
      { name: '产物正确', passed: true },
    ],
    answer: '完成',
    toolCalls: ['write_file'],
    approvals: 0,
    costUsd: 0.01,
    tokensIn: 10,
    tokensOut: 5,
    firstTurnTokens: 15,
    forcedFinal: false,
    ...overrides,
  };
}

function report(samples: Sample[], inputTargets = targets) {
  return buildReport({
    targets: inputTargets,
    tasks: [task],
    repeat: 2,
    maxCalls: 16,
    caseTimeoutMs: 240_000,
    startedAt: '2026-12-06T00:00:00.000Z',
    samples,
  });
}

test('builds a comparable target matrix when every target has every round', () => {
  const samples = targets.flatMap((target) => [sample(target), sample(target)]);
  const result = report(samples);
  assert.equal(result.schema, 3);
  assert.equal(result.acceptance.comparable, true);
  assert.deepEqual(result.acceptance.issues, []);
  assert.deepEqual(result.acceptance.taskOrder, ['edit-verify']);
  assert.deepEqual(result.acceptance.providers, ['provider-a', 'provider-b']);
  assert.equal(result.summary.byTarget.length, 2);
  assert.deepEqual(
    result.summary.byTarget.map((row) => [row.target, row.total, row.passed]),
    [
      ['provider-a:strong', 2, 2],
      ['provider-b:small', 2, 2],
    ],
  );
  assert.equal(result.summary.byModel.length, 2);
  assert.equal(result.summary.byTarget[0]?.avgFirstTurnTokens, 15);
  assert.equal(result.agentMode, 'standard');
});

test('repeated replay exposes pass rate and call variance', () => {
  const result = report([sample(targets[0], { calls: 2 }), sample(targets[0], { calls: 4 }), sample(targets[1]), sample(targets[1])]);
  const first = result.summary.byTarget[0];
  assert.equal(first?.passRate, 1);
  assert.equal(first?.callsStdev, 1);
  assert.equal(first?.elapsedStdev, 0);
});

test('marks incomplete matrices and per-target check drift as non-comparable', () => {
  const incomplete = report([sample(targets[0]), sample(targets[0]), sample(targets[1])]);
  assert.equal(incomplete.acceptance.comparable, false);
  assert.match(incomplete.acceptance.issues.join('\n'), /provider-b:small\/edit-verify 只有 1\/2 轮/);

  const drifted = report([
    sample(targets[0]),
    sample(targets[0]),
    sample(targets[1], { checks: [{ name: '只给弱模型的宽松判据', passed: true }] }),
    sample(targets[1]),
  ]);
  assert.equal(drifted.acceptance.comparable, false);
  assert.match(drifted.acceptance.issues.join('\n'), /检查目录在不同目标间不一致/);
});

test('a single-target matrix is never comparable', () => {
  const result = report([sample(targets[0]), sample(targets[0])], [targets[0]]);
  assert.equal(result.acceptance.comparable, false);
  assert.match(result.acceptance.issues.join('\n'), /只有 1 个目标/);
  const dir = mkdtempSync(join(tmpdir(), 'eval-replay-report-'));
  try {
    const summaryPath = writeSummary(result, dir);
    const text = readFileSync(summaryPath, 'utf8');
    assert.match(text, /单 Provider 矩阵只比较模型/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the fingerprint locks task source, checks and budget', () => {
  const same = taskFingerprint(task, 16, 240_000);
  assert.equal(same, taskFingerprint(task, 16, 240_000));
  const differentCheck: TaskPack = {
    ...task,
    checks() {
      return [{ name: '另一条判据', passed: true }];
    },
  };
  assert.notEqual(same, taskFingerprint(differentCheck, 16, 240_000));
  assert.notEqual(same, taskFingerprint(task, 32, 240_000));
});

test('summary and JSON never expose api keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eval-replay-report-'));
  try {
    const result = report([sample(targets[0]), sample(targets[0]), sample(targets[1]), sample(targets[1])]);
    const summaryPath = writeSummary(result, dir);
    const text = `${readFileSync(summaryPath, 'utf8')}\n${JSON.stringify(result)}`;
    assert.equal(text.includes('secret-a'), false);
    assert.equal(text.includes('secret-b'), false);
    assert.match(text, /机器断言/);
    assert.match(text, /可比/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('summary surfaces gateway runError when error is empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eval-replay-report-'));
  try {
    const failed = sample(targets[1], {
      passed: false,
      status: 'interrupted',
      error: '',
      runError: 'fetch failed',
      checks: [{ name: '产物正确', passed: false }],
    });
    const result = report([sample(targets[0]), sample(targets[0]), failed, sample(targets[1])]);
    const summaryPath = writeSummary(result, dir);
    const text = readFileSync(summaryPath, 'utf8');
    assert.match(text, /gateway/);
    assert.match(text, /fetch failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a run deadline is attributed to gauge, not model', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eval-replay-report-'));
  try {
    const failed = sample(targets[0], {
      passed: false,
      status: 'failed',
      runError: '任务已超过用户设置的截止时间',
      checks: [
        { name: '任务跑到终态', passed: false },
        { name: '产物正确', passed: false },
      ],
    });
    const result = report([failed, sample(targets[0]), sample(targets[1]), sample(targets[1])]);
    const summaryPath = writeSummary(result, dir);
    const text = readFileSync(summaryPath, 'utf8');
    assert.match(text, /题面\/量具（case\+gauge）：1/);
    assert.match(text, /模型（model）：0/);
    assert.match(text, /截止时间/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
