import { expect, test } from '@playwright/test';
import type { ModelCall, ModelInput, RunArtifact, RunInfo, RunTool } from '../src/run-api';
import { setupTaskPage } from './run-fixture';

const base = {
  sessionId: 'task-session',
  providerId: 'e2e-provider',
  model: 'e2e-model',
  cost: 0.1234,
  tokensIn: 20,
  tokensOut: 8,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
  authorization: { workspace: 'fixture', profile: 'standard' as const, readOnly: false, revision: 0 },
};

const run: RunInfo = {
  ...base,
  id: 'run-inspector',
  reworkOfRunId: 'run-original',
  objective: '验证运行检查器的一屏摘要',
  status: 'failed',
  harnessProfile: 'freehand',
  agentMode: 'minimal',
  usageStatus: 'estimated',
  budgetPolicy: 'enforce',
  budgetUsd: 2,
  deadlineAt: 1_700_000_900_000,
  verification: { type: 'task_partial' },
  problem: { code: 'REPEATED_TOOL_CALL', stage: 'tool', hint: '连续 3 次相同调用，已暂停' },
  ruleResolution: {
    schemaVersion: 1,
    applied: [
      {
        id: 'persona:document-rules',
        label: '文档规则',
        source: 'runtime',
        scope: 'run',
        priority: 1,
        trust: 'core',
        contentHash: 'h1',
        active: true,
      },
    ],
    ignored: [
      {
        id: 'persona:mcp-rules',
        label: 'MCP 规则',
        source: 'runtime',
        scope: 'run',
        priority: 1,
        trust: 'core',
        contentHash: 'h2',
        active: false,
      },
    ],
    conflicts: [],
  },
  capabilityResolution: {
    selected: ['files'],
    tools: ['read_file', 'edit_file'],
    reason: '目标与工具匹配',
    conflicts: [],
  },
};

const child: RunInfo = {
  ...base,
  id: 'run-inspector-child',
  parentId: run.id,
  objective: '子任务',
  status: 'completed',
  verification: { type: 'task_verified' },
};

const tools: RunTool[] = [
  { id: 't1', name: 'read_file', status: 'succeeded', argsSummary: 'a.ts', sideEffect: 'read', sideEffectOutcome: 'none' },
  { id: 't2', name: 'write_file', status: 'succeeded', argsSummary: 'b.ts', sideEffect: 'write', sideEffectOutcome: 'applied' },
  { id: 't3', name: 'powershell', status: 'failed', argsSummary: 'npm test', sideEffect: 'write', sideEffectOutcome: 'not_started' },
  {
    id: 't4',
    name: 'http_fetch',
    status: 'unknown',
    argsSummary: 'GET https://example.com',
    sideEffect: 'external',
    sideEffectOutcome: 'unknown',
  },
  { id: 't5', name: 'apply_patch', status: 'started', argsSummary: 'c.ts', sideEffect: 'write', sideEffectOutcome: 'not_started' },
];

const inputs: ModelInput[] = [
  {
    id: 'input-1',
    turn: 3,
    providerId: 'e2e-provider',
    model: 'e2e-model',
    createdAt: 1_700_000_100_000,
    usage: { inputTokens: 20, window: 200, outputReserve: 10, outputLimitSource: 'model' },
    diagnostics: {
      messageTokens: 12,
      toolTokens: 8,
      sources: [],
      fingerprint: 'fp',
      measurement: 'tokenizer',
      resumedFromTurn: 2,
    },
    messages: [],
    tools: [],
  },
];

const calls: ModelCall[] = [
  {
    id: 'call-1',
    purpose: 'agent',
    providerId: 'e2e-provider',
    model: 'e2e-model',
    status: 'succeeded',
    usageStatus: 'reported',
    priceSource: 'model',
    inputEstimate: 0,
  },
];

const artifacts: RunArtifact[] = [
  { id: 'a1', runId: run.id, callId: 'call-1', kind: 'file', label: 'a.ts', ref: 'file://a.ts', createdAt: 1 },
  { id: 'a2', runId: run.id, callId: 'call-1', kind: 'file', label: 'b.ts', ref: 'file://b.ts', createdAt: 2 },
];

test('运行检查器一屏展示状态、验收、副作用与失败归因', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/v2/runs', (route) => route.fulfill({ json: [run] }));
  await page.route('**/api/v2/runs/run-inspector', (route) => route.fulfill({ json: run }));
  await page.route('**/api/v2/runs/run-inspector/children', (route) => route.fulfill({ json: [child] }));
  await page.route('**/api/v2/runs/run-inspector/tools', (route) => route.fulfill({ json: tools }));
  await page.route('**/api/v2/runs/run-inspector/inputs', (route) => route.fulfill({ json: inputs }));
  await page.route('**/api/v2/runs/run-inspector/artifacts', (route) => route.fulfill({ json: artifacts }));
  await page.route('**/api/v2/runs/run-inspector/model-calls?offset=0', (route) => route.fulfill({ json: calls }));
  await page.route('**/api/v2/runs/run-inspector/plugins', (route) =>
    route.fulfill({ json: { plugins: [], grant: { enabled: true, permissions: [], dependencies: [] } } }),
  );

  await page.goto('/?view=runs');
  await expect(page.locator('[data-slot="card-title"]').filter({ hasText: run.objective })).toBeVisible();
  await page.getByRole('button', { name: '诊断与子任务' }).click();
  await expect(page.locator('[data-motion="runs-inspecting"]')).toHaveCount(1);
  await expect(page.getByTestId('run-inspector-dock').locator('[data-motion="run-dock-enter"]')).toHaveCount(1);

  const summary = page.getByTestId('run-inspector-summary');
  await expect(summary).toBeVisible();
  await expect(summary.getByText('机器验收部分通过')).toBeVisible();
  await expect(summary.getByText('失败', { exact: true })).toBeVisible();
  await expect(summary.getByText('极简')).toBeVisible();
  await expect(summary.getByText('重做自 run-orig')).toBeVisible();
  await expect(summary.getByText(/权限：标准/)).toBeVisible();
  await expect(summary.getByText(/规则：1 生效 · 1 忽略 · 0 冲突 · 能力：1 选中 \/ 2 工具 · 0 冲突/)).toBeVisible();
  await expect(summary.getByText('（估算）')).toBeVisible();
  await expect(summary.getByText(/5次 · 成功2 · 失败1 · 进行中1 · 未知1/)).toBeVisible();
  await expect(summary.getByText('已发生 1 · 未开始 2 · 未知 1 · 只读 1')).toBeVisible();
  await expect(summary.getByText(/20 \/ 200 tokens（分词器）/)).toBeVisible();
  await expect(summary.getByText(/失败归因：REPEATED_TOOL_CALL/)).toBeVisible();
  await summary.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/run-inspector.png' });
  await summary.screenshot({ path: 'test-results/run-inspector-summary.png' });
});
