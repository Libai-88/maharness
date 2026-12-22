import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { EvalTarget } from '../../loop/targets';
import type { OutcomeSample } from '../report';
import {
  applyManualReviews,
  buildOutcomeReport,
  compareSummaries,
  normalizeManualReviews,
  renderSummaryMarkdown,
  summarizeSamples,
} from '../report';
import { runOutcomeBaselineCase } from '../run';
import { countByCategory, selfCheckSuite, suiteFingerprint, validateSuite } from '../suite';
import { OUTCOME_TASKS, outcomeTaskById } from '../tasks';
import { patchDocx, write } from '../tasks/helpers';
import type { OutcomeTask } from '../types';

function sample(patch: Partial<OutcomeSample>): OutcomeSample {
  return {
    harness: 'maharness',
    target: 'target-a',
    provider: 'provider-a',
    model: 'model-a',
    task: 'code-range-inclusive',
    category: 'code',
    difficulty: 'easy',
    passed: true,
    checks: [{ name: 'ok', passed: true }],
    checksPassed: 1,
    checksTotal: 1,
    checkRate: 1,
    status: 'completed',
    elapsedMs: 100,
    calls: 2,
    turns: 1,
    costUsd: 0.01,
    tokensIn: 100,
    tokensOut: 20,
    toolCalls: [],
    approvals: 0,
    ...patch,
  };
}

test('outcome 任务集自检：setup 后至少一项失败，应用参考解后全部断言通过', async () => {
  const summary = await selfCheckSuite();
  assert.equal(summary.passed, true, summary.issues.join('\n'));
  assert.ok(summary.tasks >= 30 && summary.tasks <= 50, `任务数 ${summary.tasks}`);
  for (const [category, count] of Object.entries(summary.byCategory)) assert.ok(count >= 6, `${category} 只有 ${count} 题`);
  assert.equal(validateSuite().length, 0);
  assert.deepEqual(countByCategory(), summary.byCategory);
});

test('任务集结构与指纹：重复 id/规模异常被拒绝，改题面会改变指纹', () => {
  const issues = validateSuite([OUTCOME_TASKS[0], { ...OUTCOME_TASKS[0] }]);
  assert.ok(issues.some((issue) => issue.includes('id 重复')));
  assert.ok(issues.some((issue) => issue.includes('30–50')));
  const base = suiteFingerprint(OUTCOME_TASKS);
  const modified = suiteFingerprint([{ ...OUTCOME_TASKS[0], prompt: `${OUTCOME_TASKS[0].prompt}（变更）` }, ...OUTCOME_TASKS.slice(1)]);
  assert.notEqual(base, modified);
  assert.equal(base, suiteFingerprint(OUTCOME_TASKS));
});

test('报告汇总：成功率、检查通过率、耗时、成本与未知成本', () => {
  const rows = [
    sample({ elapsedMs: 100, costUsd: 0.01, checksPassed: 1, checksTotal: 2, checkRate: 0.5, passed: false }),
    sample({ elapsedMs: 300, costUsd: 0.03, checksPassed: 2, checksTotal: 2, checkRate: 1, passed: true }),
    sample({ elapsedMs: 500, costUsd: null, tokensIn: null, tokensOut: null }),
  ];
  const summary = summarizeSamples(rows);
  assert.equal(summary.trials, 3);
  assert.equal(summary.passed, 2);
  assert.equal(summary.passRate, 0.6667);
  assert.equal(summary.avgCheckRate, 0.8333);
  assert.equal(summary.avgElapsedMs, 300);
  assert.equal(summary.p95ElapsedMs, 500);
  assert.equal(summary.avgCalls, 2);
  assert.equal(summary.totalKnownCostUsd, 0.04);
  assert.equal(summary.avgKnownCostUsd, 0.02);
  assert.equal(summary.unknownCostTrials, 1);
  assert.equal(summary.totalTokensIn, 200);
});

test('基线对比：成功率下降会被标记为回归，人工复核结果可合并', () => {
  const baseline = summarizeSamples([sample({ passed: true })]);
  const current = summarizeSamples([sample({ passed: false, checkRate: 0.5, checksPassed: 1, checksTotal: 2 })]);
  const comparison = compareSummaries(current, baseline);
  assert.equal(comparison.deltas.passRate, -1);
  assert.ok(comparison.regressions.some((item) => item.includes('任务成功率下降')));
  assert.ok(comparison.regressions.some((item) => item.includes('平均检查通过率下降')));

  const reviews = normalizeManualReviews({
    reviews: [
      { task: 'code-range-inclusive', harness: 'maharness', target: 'target-a', manualEdits: 2, accepted: true, notes: '补了边界' },
    ],
  });
  const merged = applyManualReviews([sample({})], reviews);
  assert.equal(merged[0]?.manualEdits, 2);
  assert.equal(merged[0]?.accepted, true);
  assert.equal(merged[0]?.reviewNotes, '补了边界');
  assert.throws(() => normalizeManualReviews({ reviews: 'bad' }), /reviews 数组/);
  assert.throws(() => normalizeManualReviews({ reviews: [{ task: 'x', manualEdits: -1 }] }), /非负数/);
});

test('报告生成与 Markdown 摘要包含基线对比与未通过明细', () => {
  const tasks = OUTCOME_TASKS.slice(0, 2);
  const meta = tasks.map((task) => ({
    id: task.id,
    category: task.category,
    difficulty: task.difficulty,
    name: task.name,
    rubric: task.rubric,
  }));
  const fingerprint = suiteFingerprint(OUTCOME_TASKS);
  const baseInput = {
    startedAt: '2026-12-21T00:00:00.000Z',
    finishedAt: '2026-12-21T00:01:00.000Z',
    repeat: 1,
    maxCalls: 20,
    caseTimeoutMs: 240_000,
    suiteVersion: 1,
    suiteFingerprint: fingerprint,
    tasks: meta,
  };
  const baseline = buildOutcomeReport({ ...baseInput, samples: [sample({})] });
  const report = buildOutcomeReport({
    ...baseInput,
    samples: [
      sample({ passed: false, checks: [{ name: 'range 行为正确', passed: false }], checksPassed: 0, checksTotal: 1, checkRate: 0 }),
      sample({ harness: 'baseline', costUsd: null, tokensIn: null, tokensOut: null }),
    ],
    baselineReport: { path: 'old.json', report: baseline },
  });
  assert.equal(report.schema, 1);
  assert.equal(report.samples.length, 2);
  assert.equal(report.byGroup.length, 2);
  assert.equal(report.baselineReport?.sameSuite, true);
  assert.ok((report.baselineReport?.comparison.regressions.length ?? 0) > 0);
  assert.equal(report.humanReview.reviewed, 0);
  const markdown = renderSummaryMarkdown(report);
  assert.ok(markdown.includes('# Outcome Benchmark 报告'));
  assert.ok(markdown.includes('## 按类别'));
  assert.ok(markdown.includes('## 基线对比'));
  assert.ok(markdown.includes('## 未通过明细'));
  assert.ok(markdown.includes('range 行为正确'));
  assert.ok(markdown.includes('code-range-inclusive'));
});

test('外部基线命令：退出码与产物断言共同决定结果，失败时记录错误', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-outcome-baseline-'));
  const fixture = join(import.meta.dirname, 'fixtures', 'fake-baseline.mjs');
  const command = `"${process.execPath}" "${fixture}"`;
  const target: EvalTarget = {
    id: 'fake-target',
    label: 'Fake',
    provider: 'fake',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: 'fake-key',
    model: 'fake-model',
  };
  const task: OutcomeTask = {
    id: 'baseline-smoke',
    category: 'code',
    difficulty: 'easy',
    name: '基线命令烟雾测试',
    rubric: '测试夹具',
    prompt: 'baseline prompt',
    setup() {},
    reference() {},
    checks(workspace) {
      return [
        { name: 'delivered 内容包含 prompt', passed: readFileSync(join(workspace, 'delivered.txt'), 'utf8').endsWith('baseline prompt') },
      ];
    },
  };
  try {
    const ok = await runOutcomeBaselineCase(target, task, join(root, 'ok'), command, 15_000);
    assert.equal(ok.passed, true);
    assert.equal(ok.costUsd, null);
    assert.equal(ok.checksTotal, 2);

    process.env.FAKE_BASELINE_FAIL = '1';
    const failed = await runOutcomeBaselineCase(target, task, join(root, 'fail'), command, 15_000);
    delete process.env.FAKE_BASELINE_FAIL;
    assert.equal(failed.passed, false);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error, 'BASELINE_EXIT_3');
    assert.ok(failed.checks.some((item) => item.name === '基线命令正常退出' && !item.passed));
  } finally {
    delete process.env.FAKE_BASELINE_FAIL;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('Word 交付物判定：接受 outputs 修订副本并保留原件', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-outcome-deliverable-'));
  const reviewDir = mkdtempSync(join(tmpdir(), 'mh-outcome-review-'));
  try {
    const amountTask = outcomeTaskById('doc-word-fix-amount')!;
    await amountTask.setup(root);
    const revised = join(root, 'outputs', 'run-1', 'contract-revised.docx');
    mkdirSync(dirname(revised), { recursive: true });
    copyFileSync(join(root, 'contract.docx'), revised);
    await patchDocx(root, 'outputs/run-1/contract-revised.docx', [
      { from: '合同金额：人民币 50,000 元。', to: '合同金额：人民币 60,000 元。' },
    ]);
    const amountChecks = await amountTask.checks(root);
    assert.ok(
      amountChecks.every((item) => item.passed),
      amountChecks
        .filter((item) => !item.passed)
        .map((item) => item.name)
        .join('；'),
    );
    assert.ok(readFileSync(join(root, 'contract.docx')).length > 0, '原件应保留');

    const reviewTask = outcomeTaskById('doc-word-review-report')!;
    await reviewTask.setup(reviewDir);
    write(
      reviewDir,
      'outputs/run-1/review-abc123.md',
      '- 「月度汇总金额为 8,000 元。」与「明细合计金额为 6,000 元」矛盾。\n- 「15 个工作日」与员工手册规定的 30 个工作日冲突。\n',
    );
    const reviewChecks = await reviewTask.checks(reviewDir);
    assert.ok(
      reviewChecks.every((item) => item.passed),
      reviewChecks
        .filter((item) => !item.passed)
        .map((item) => item.name)
        .join('；'),
    );

    const broken = mkdtempSync(join(tmpdir(), 'mh-outcome-broken-'));
    try {
      await amountTask.setup(broken);
      rmSync(join(broken, 'contract.docx'));
      const brokenChecks = await amountTask.checks(broken);
      assert.ok(
        brokenChecks.some((item) => item.name === '原件其他段落未被破坏' && !item.passed),
        '删掉原件必须判失败',
      );
    } finally {
      rmSync(broken, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(reviewDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
