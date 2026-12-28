import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { backupCenterFixture, backupVerifyFixture } from './backup-fixture';
import { securityCenterFixture } from './security-fixture';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

async function checkAccessibility(page: Page) {
  await expect
    .poll(() =>
      page
        .locator('[data-sonner-toast][data-removed="false"]')
        .evaluateAll((elements) => elements.every((element) => getComputedStyle(element).opacity === '1')),
    )
    .toBe(true);
  await page.addScriptTag({ content: axeSource });
  await page.evaluate(async () => {
    const deadline = Date.now() + 1200;
    while (Date.now() < deadline && document.getAnimations().some((item) => item.playState === 'running')) {
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  });
  const violations = await page.evaluate(async () => {
    const result = await (
      window as unknown as {
        axe: { run(): Promise<{ violations: { id: string; impact: string }[] }> };
      }
    ).axe.run();
    return result.violations.filter((item) => item.impact === 'serious' || item.impact === 'critical').map((item) => item.id);
  });
  expect(violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function setupBackupPage(page: Page) {
  const security = securityCenterFixture();
  const status = backupCenterFixture();
  let createSeq = 0;
  const mutations: { path: string; method: string; body: Record<string, unknown> }[] = [];
  const now = Date.now();
  const demoArchive = 'D:/maharness/data/tenant-archives/default/default-2026-12-27.mhb';
  const workspace = {
    backups: [] as Record<string, unknown>[],
    plans: [] as Record<string, unknown>[],
    archivesByTenant: {
      default: [{ name: 'default-2026-12-27.mhb', file: demoArchive, bytes: 4096, mtimeMs: now }],
    } as Record<string, { name: string; file: string; bytes: number; mtimeMs: number }[]>,
    masterKeyAvailable: true,
    backupRoot: 'D:/maharness/data/tenant-backups',
    archiveRoot: 'D:/maharness/data/tenant-archives',
  };
  const session = {
    id: 'backup-session',
    title: '备份恢复检查',
    mode: 'normal',
    provider: 'design',
    model: 'design-model',
    pinned: 0,
    archived: 0,
    updatedAt: now,
    createdAt: now,
  };
  const provider = {
    id: 'design',
    label: '设计模型',
    baseUrl: 'https://example.test/v1',
    model: 'design-model',
    protocol: 'openai',
    priceIn: 0,
    priceOut: 0,
    enabled: true,
    hasKey: true,
    apiKeyMasked: 'sk-***',
    toolCheck: { status: 'unknown' },
    createdAt: 1,
    updatedAt: 8,
  };
  const config = {
    revision: 'config-1',
    context: { maxTokens: 60000 },
    cache: { l1Threshold: 0.58, l2TtlMin: 30 },
    agent: { fallbackProviders: [], maxTurns: 30 },
    provider: {},
    taskTypes: ['默认'],
    routingTargets: [{ value: 'design@design-model', label: '设计模型', vision: true, contextWindow: 64000 }],
  };
  const memoryStats = {
    total: 0,
    active: 0,
    pinned: 0,
    expired: 0,
    revoked: 0,
    blocks: 0,
    limits: { factsPerTenant: 500, blocksPerTenant: 32, factTextMax: 1000, blockNameMax: 64, blockContentMax: 2000 },
  };

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    let body: Record<string, unknown> = {};
    if (method !== 'GET') {
      try {
        body = (request.postDataJSON() as Record<string, unknown>) ?? {};
      } catch {
        body = {};
      }
      mutations.push({ path, method, body });
    }
    if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: '' });
    if (path === '/api/maintenance/db' && method === 'GET') return route.fulfill({ json: status });
    if (path === '/api/maintenance/db/backup' && method === 'POST') {
      createSeq += 1;
      const created = {
        name: `agent-2026-12-27T08-0${createSeq}-00-000-manual.db`,
        kind: 'manual' as const,
        sizeBytes: 2_048_000 + createSeq,
        modifiedAt: now + createSeq,
      };
      status.backups = [created, ...status.backups];
      return route.fulfill({ json: { ok: true, name: created.name, backup: created } });
    }
    const backupMatch = /^\/api\/maintenance\/db\/backups\/([^/]+)(?:\/(verify|download))?$/.exec(path);
    if (backupMatch) {
      const name = decodeURIComponent(backupMatch[1]);
      const action = backupMatch[2];
      if (action === 'verify' && method === 'POST') {
        return route.fulfill({ json: backupVerifyFixture(name) });
      }
      if (!action && method === 'DELETE') {
        const snapshot = backupCenterFixture();
        const target = snapshot.backups.find((item) => item.name === name);
        status.backups = status.backups.filter((item) => item.name !== name);
        return route.fulfill({ json: { ok: true, name, backup: target ?? null } });
      }
    }
    if (path === '/api/maintenance/db/restore' && method === 'POST') {
      const target = status.backups.find((item) => item.name === String(body.name)) ?? status.backups[0];
      const safety = {
        name: 'agent-2026-12-27T08-05-00-000-pre-restore.db',
        kind: 'pre-restore' as const,
        sizeBytes: 2_100_000,
        modifiedAt: now + 300_000,
      };
      if (!status.backups.some((item) => item.name === safety.name)) status.backups = [safety, ...status.backups];
      const pendingRestore = {
        backupName: target.name,
        requestedAt: now + 300_000,
        safetyBackup: safety.name,
        sha256: 'c'.repeat(64),
        schemaVersion: 30,
      };
      status.pendingRestore = pendingRestore;
      return route.fulfill({ json: { ok: true, pendingRestore, backup: target } });
    }
    if (path === '/api/maintenance/db/restore/cancel' && method === 'POST') {
      status.pendingRestore = null;
      return route.fulfill({ json: { ok: true, canceled: true } });
    }
    if (path === '/api/maintenance/workspaces' && method === 'GET') return route.fulfill({ json: workspace });
    if (path === '/api/maintenance/workspaces/snapshot' && method === 'POST') {
      workspace.backups.push({ tenantId: body.tenantId, createdAt: now, bytes: 4096, files: 2 });
      return route.fulfill({
        json: {
          dir: 'D:/maharness/data/tenant-backups/default-now',
          manifest: { tenantId: body.tenantId, createdAt: now, bytes: 4096, files: 2 },
        },
      });
    }
    if (path === '/api/maintenance/workspaces/archive' && method === 'POST') {
      const file = `D:/maharness/data/tenant-archives/${String(body.tenantId)}/default-new.mhb`;
      workspace.archivesByTenant.default = [
        { name: 'default-new.mhb', file, bytes: 5120, mtimeMs: now + 1 },
        ...workspace.archivesByTenant.default,
      ];
      return route.fulfill({
        json: {
          ok: true,
          file,
          tenantId: body.tenantId,
          header: { tenantId: body.tenantId, createdAt: now, kdf: 'key', files: 2, bytes: 5120 },
          entryCount: 2,
          bytes: 5120,
          sha256: 'd'.repeat(64),
        },
      });
    }
    if (path === '/api/maintenance/workspaces/archives/verify' && method === 'POST') {
      return route.fulfill({
        json: {
          ok: true,
          header: { tenantId: 'default', createdAt: now, kdf: 'key', files: 2, bytes: 4096 },
          entryCount: 2,
          bytes: 4096,
          sha256: 'e'.repeat(64),
        },
      });
    }
    if (path === '/api/maintenance/workspaces/archives/restore-plan' && method === 'POST') {
      return route.fulfill({
        json: {
          ok: true,
          tenantId: 'default',
          target: 'D:/ws',
          targetExists: true,
          requiresSafetySnapshot: true,
          entryCount: 2,
          bytes: 4096,
          warnings: ['恢复前将自动创建当前工作区安全快照，原目录保留为 pre-restore 备份'],
        },
      });
    }
    if (path === '/api/maintenance/workspaces/archives/restore' && method === 'POST') {
      return route.fulfill({
        json: { target: 'D:/ws', tenantId: 'default', safetyBackup: 'D:/data/tenant-backups/default-safety', restoredFiles: 2 },
      });
    }
    if (path === '/api/maintenance/workspaces/archives/copy' && method === 'POST') {
      return route.fulfill({
        json: { file: `${String(body.targetDir)}/default-2026-12-27.mhb`, targetDir: body.targetDir, sha256: 'e'.repeat(64), bytes: 4096 },
      });
    }
    if (path === '/api/maintenance/workspaces/plans' && method === 'POST') {
      const plan = {
        id: 'plan-e2e',
        tenantId: String(body.tenantId),
        intervalMinutes: Number(body.intervalMinutes),
        keep: Number(body.keep),
        enabled: body.enabled !== false,
        nextRunAt: now + 60_000,
        history: [],
      };
      workspace.plans = [plan, ...workspace.plans.filter((item) => item.tenantId !== plan.tenantId)];
      return route.fulfill({ json: plan });
    }

    let data: unknown = {};
    if (path === '/api/commands/list') data = { commands: [] };
    else if (path === '/api/sessions') data = [session];
    else if (/\/messages$/.test(path)) data = [];
    else if (/\/checkpoint$/.test(path)) data = { exists: false };
    else if (path === '/api/models') data = [{ id: 'design@design-model', provider: 'design', model: 'design-model', label: '设计模型' }];
    else if (path === '/api/providers') data = [provider];
    else if (path === '/api/config') data = config;
    else if (path === '/api/items') data = { items: [], projects: [] };
    else if (path === '/api/workbench/summary')
      data = {
        schemaVersion: 1,
        today: new Date().toISOString().slice(0, 10),
        todayItems: [],
        overdue: [],
        upcoming: [],
        unscheduled: [],
        pendingAutomations: [],
        automations: [],
        recentRuns: [],
        artifacts: [],
        projects: [],
        notes: [],
        metrics: {
          schemaVersion: 1,
          firstTaskSuccessRate: null,
          takeoverRate: null,
          recoveredAfterFailureRate: null,
          automaticRecoveryRate: null,
          invalidToolCalls: 0,
          duplicateToolCalls: 0,
          capabilitySelectionFailures: 0,
          durationMs: 0,
          modelCalls: 0,
          costUsd: 0,
        },
      };
    else if (path === '/api/automations') data = { automations: [], occurrences: [] };
    else if (path === '/api/v2/runs') data = [];
    else if (path === '/api/v2/workspace/permissions')
      data = { workspace: 'D:/workspace', profile: 'standard', revision: 0, pluginDevelopment: { enabled: false } };
    else if (path === '/api/memory') data = { facts: [], total: 0, stats: memoryStats };
    else if (path === '/api/memory/blocks') data = { blocks: [], stats: memoryStats };
    else if (path === '/api/rules')
      data = { globalFiles: [], projectFiles: [], policy: [], errors: [], promptChars: 0, policyRevisions: {}, ruleFileRevisions: {} };
    else if (path === '/api/skills') data = { installed: [], market: [] };
    else if (path === '/api/skills/lock') data = { skills: [] };
    else if (path === '/api/plugins') data = [];
    else if (path === '/api/plugins/diagnostics') data = [];
    else if (path === '/api/nav') data = { items: [] };
    else if (path === '/api/personas') data = [];
    else if (path === '/api/local-engines') data = { revision: 'engines-1', engines: [], errors: [], enabled: 0, writable: 0 };
    else if (path === '/api/trace/stats') data = { trace: {}, cache: {}, l1Enabled: true };
    else if (path === '/api/materials/capabilities')
      data = {
        document: true,
        search: false,
        ocr: { image: false, pdf: false, config: { command: '', args: ['{file}', 'stdout'], pdfCommand: '', pdfArgs: [] } },
      };
    else if (path === '/api/stats')
      data = {
        overview: { sessions: 1, messages: 0, tokensIn: 0, tokensOut: 0, cost: 0, truncations: 0 },
        process: { steps: 0, llmCalls: 0, toolCalls: 0, cost: 0 },
        context: {
          maxTokens: 60000,
          quality: {
            injections: 0,
            compactions: 0,
            truncations: 0,
            modelRoutes: 0,
            reasoningHints: 0,
            toolDefinitions: 0,
            toolDefBytes: 0,
          },
        },
        cache: {
          l1Enabled: true,
          l1Threshold: 0.58,
          l2TtlMin: 30,
          l1: { hits: 0, misses: 0, rate: 0 },
          l2: { hits: 0, misses: 0, rate: 0 },
          l3: { hits: 0, tokens: 0, realHits: 0, realTokens: 0, realRate: 0 },
          overall: { served: 0, rate: 0 },
          savedCost: 0,
        },
      };
    else if (path === '/api/security')
      data = {
        bind: '127.0.0.1:3000',
        mutationAuthRequired: true,
        mutationTokenHeader: 'x-maharness-token',
        approvalTokenRequired: true,
        masterKey: { state: 'ready', available: true },
        credentials: { broken: [] },
        policy: {},
      };
    else if (path === '/api/security/center') data = security.center;
    else if (path === '/api/security/secrets') data = security.secrets;
    else if (path === '/api/security/audit') data = security.auditPage;
    else if (path === '/api/workspaces') data = [{ id: 'workspace', path: 'D:/workspace', current: true }];
    return route.fulfill({ json: data });
  });

  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await expect(page.getByRole('tab', { name: '通用', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '备份与恢复', exact: true }).click();
  await expect(page.getByTestId('backup-center')).toBeVisible();
  return { mutations, status };
}

test('备份与恢复：状态总览、校验、暂存/取消恢复、删除与立即备份', async ({ page }, testInfo) => {
  const { mutations, status } = await setupBackupPage(page);
  const manualName = 'agent-2026-12-27T07-30-00-000-manual.db';
  const autoName = 'agent-2026-12-27T03-00-00-000-auto.db';

  await expect(page.getByRole('heading', { name: '备份与恢复', level: 1 })).toBeVisible();
  await expect(page.getByTestId('backup-health-card')).toContainText('完整性、容量与恢复状态');
  await expect(page.getByTestId('backup-health-card')).toContainText(
    '保留策略：启动自动备份 7 份 · 人工备份 10 份 · 恢复前安全快照 5 份。',
  );
  await expect(page.getByTestId('backup-row')).toHaveCount(3);
  await expect(page.getByText('agent.db.pre-v2-1700000000000-legacy.sqlite').first()).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('backup-center-1440.png') });

  const manualRow = page.getByTestId('backup-row').filter({ hasText: manualName });
  await manualRow.getByRole('button', { name: '校验', exact: true }).click();
  await expect(manualRow.getByText('校验通过 · schema v30 · 会话 4 · 消息 18 · 表 12')).toBeVisible();
  expect(mutations.some((item) => item.path.endsWith('/verify') && item.method === 'POST')).toBe(true);

  await page.getByRole('button', { name: /人工/ }).click();
  await expect(page.getByTestId('backup-row')).toHaveCount(1);
  await page.getByRole('button', { name: /全部/ }).click();
  await page.getByRole('textbox', { name: '筛选备份文件名' }).fill('no-such-file');
  await expect(page.getByText('没有符合当前筛选的备份。')).toBeVisible();
  await expect(page.getByTestId('backup-row')).toHaveCount(0);
  await page.getByRole('button', { name: '清除筛选', exact: true }).click();
  await expect(page.getByTestId('backup-row')).toHaveCount(3);

  await manualRow.getByRole('button', { name: '恢复…', exact: true }).click();
  const restoreDialog = page.getByRole('alertdialog');
  await expect(restoreDialog.getByRole('heading', { name: '暂存恢复数据库备份？' })).toBeVisible();
  await expect(restoreDialog).toContainText('下次启动应用后才会再次校验并原子替换主库');
  await restoreDialog.getByRole('button', { name: '暂存恢复', exact: true }).click();
  await expect(page.getByTestId('pending-restore-banner')).toContainText(manualName);
  await expect(page.getByTestId('pending-restore-banner')).toContainText('已暂存恢复计划，重启应用后生效');
  expect(status.pendingRestore?.backupName).toBe(manualName);
  expect(
    mutations.some((item) => item.path === '/api/maintenance/db/restore' && item.body.name === manualName && item.body.confirm === true),
  ).toBe(true);
  await expect(
    page.getByTestId('backup-row').filter({ hasText: manualName }).getByRole('button', { name: '恢复…', exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByTestId('backup-row').filter({ hasText: manualName }).getByRole('button', { name: '删除…', exact: true }),
  ).toBeDisabled();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('backup-center-pending-1440.png') });

  await page.getByRole('button', { name: '取消待生效恢复', exact: true }).click();
  await expect(page.getByTestId('pending-restore-banner')).toHaveCount(0);
  expect(status.pendingRestore).toBeNull();
  expect(mutations.some((item) => item.path === '/api/maintenance/db/restore/cancel' && item.method === 'POST')).toBe(true);

  const autoRow = page.getByTestId('backup-row').filter({ hasText: autoName });
  await autoRow.getByRole('button', { name: '删除…', exact: true }).click();
  const deleteDialog = page.getByRole('alertdialog');
  await expect(deleteDialog.getByRole('heading', { name: '删除这份数据库备份？' })).toBeVisible();
  await deleteDialog.getByRole('button', { name: '确认删除', exact: true }).click();
  await expect(page.getByTestId('backup-row').filter({ hasText: autoName })).toHaveCount(0);
  expect(
    mutations.some((item) => item.path.endsWith(encodeURIComponent(autoName)) && item.method === 'DELETE' && item.body.confirm === true),
  ).toBe(true);

  await page.getByRole('button', { name: '立即备份', exact: true }).click();
  await expect(page.getByTestId('backup-row')).toHaveCount(4);
  await expect(page.getByTestId('backup-list-card')).toContainText('agent-2026-12-27T08-01-00-000-manual.db');
  expect(mutations.some((item) => item.path === '/api/maintenance/db/backup' && item.method === 'POST')).toBe(true);

  const archiveCard = page.getByTestId('workspace-backup-card');
  await expect(archiveCard.getByTestId('workspace-archive-default-2026-12-27.mhb')).toBeVisible();
  await archiveCard.getByRole('button', { name: '校验', exact: true }).click();
  await expect(page.getByText(/校验通过：2 个文件/).first()).toBeVisible();
  expect(mutations.some((item) => item.path === '/api/maintenance/workspaces/archives/verify')).toBe(true);
  await archiveCard.getByRole('button', { name: '恢复预览', exact: true }).click();
  await expect(archiveCard.getByTestId('workspace-restore-plan')).toContainText('覆盖前自动安全快照');
  await archiveCard.getByRole('button', { name: '确认恢复', exact: true }).click();
  await expect(page.getByText(/已恢复 2 个文件/).first()).toBeVisible();
  expect(mutations.some((item) => item.path === '/api/maintenance/workspaces/archives/restore' && item.body.confirm === true)).toBe(true);
  await archiveCard.getByRole('button', { name: '保存计划', exact: true }).click();
  await expect(archiveCard.getByTestId('workspace-plan-plan-e2e')).toBeVisible();
  await expect(archiveCard).toContainText('每 60 分钟 · 保留 5 份');
  await checkAccessibility(page);
});
