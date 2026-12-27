import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import type { Automation, AutomationOccurrence, AutomationTrigger } from '../src/automation-api';
import type { AutomationAlert } from '../src/automation-alerts-types';
import { setupTaskPage } from './run-fixture';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

function makeAutomation(id: string, patch: Partial<Automation> = {}): Automation {
  return {
    id,
    workspace: 'D:/workspace',
    createdBy: 'user',
    materials: [],
    name: `值守 ${id}`,
    prompt: `任务 ${id} 的说明`,
    state: 'active',
    approval: 'approved',
    revision: 1,
    trigger: { type: 'manual' },
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function makeOccurrence(id: string, automationId: string, patch: Partial<AutomationOccurrence> = {}): AutomationOccurrence {
  return {
    id,
    automationId,
    occurrenceKey: id,
    dueAt: Date.now() - 600_000,
    state: 'completed',
    updatedAt: Date.now(),
    ...patch,
  };
}

function scheduleData() {
  const now = Date.now();
  const automations: Automation[] = [
    makeAutomation('pending-weekly', {
      name: '每周整理项目进展',
      state: 'draft',
      approval: 'pending',
      revision: 3,
      nextDueAt: now + 45 * 60_000,
      trigger: { type: 'schedule', recurrence: 'weekly', time: '09:00', timeZone: 'Asia/Shanghai', dayOfWeek: 1 },
    }),
    makeAutomation('active-late', {
      name: '组会前检查清单',
      revision: 5,
      nextDueAt: now + 3 * 3_600_000,
      trigger: { type: 'manual' },
    }),
    makeAutomation('active-early', {
      name: '文献更新盯梢',
      revision: 7,
      nextDueAt: now + 30 * 60_000,
      trigger: { type: 'url', url: 'https://www.example.com/news' },
      retryPolicy: { maxAttempts: 3, backoffMs: 60_000, backoffMultiplier: 2 },
      misfireGraceMs: 3_600_000,
    }),
    makeAutomation('paused-file', {
      name: '报告改动汇总',
      state: 'paused',
      revision: 2,
      trigger: { type: 'file', path: '资料/报告.csv' },
    }),
  ];
  const occurrences: AutomationOccurrence[] = [
    makeOccurrence('occ-run', 'active-early', {
      state: 'running',
      dueAt: now - 600_000,
      runId: 'run-1',
      run: { status: 'running', sessionId: 'task-session' },
    }),
    makeOccurrence('occ-failed', 'active-early', {
      state: 'failed',
      dueAt: now - 3_600_000,
      run: { status: 'failed', sessionId: 'task-session', error: '模型超时' },
    }),
    makeOccurrence('occ-missing', 'active-early', {
      state: 'failed',
      dueAt: now - 7_200_000,
      runMissing: true,
    }),
  ];
  return { automations, occurrences };
}

interface RecordedCall {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}

function routeAutomations(
  page: Page,
  initial: { automations: Automation[]; occurrences: AutomationOccurrence[]; alerts?: AutomationAlert[]; alertPolicy?: number },
) {
  const calls: RecordedCall[] = [];
  let automations = [...initial.automations];
  let occurrences = [...initial.occurrences];
  let alerts = [...(initial.alerts ?? [])];
  let alertPolicy = { criticalThreshold: initial.alertPolicy ?? 3 };
  let nextId = 1;

  page.route('**/api/automations**', async (route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    const body = method === 'GET' ? undefined : (request.postDataJSON() as Record<string, unknown> | undefined);
    calls.push({ method, path, body });

    const alertCounts = () => {
      const open = alerts.filter((alert) => alert.status === 'open').length;
      const acknowledged = alerts.filter((alert) => alert.status === 'acknowledged').length;
      const resolved = alerts.filter((alert) => alert.status === 'resolved').length;
      return { open, acknowledged, resolved, active: open + acknowledged, total: alerts.length };
    };
    if (path === '/api/automations/alerts' && method === 'GET') {
      return route.fulfill({ json: { alerts, counts: alertCounts(), policy: alertPolicy } });
    }
    if (path === '/api/automations/alerts/policy' && method === 'GET') {
      return route.fulfill({ json: { policy: alertPolicy } });
    }
    if (path === '/api/automations/alerts/policy' && method === 'PUT') {
      const threshold = Number(body?.criticalThreshold);
      alertPolicy = { criticalThreshold: threshold };
      alerts = alerts.map((alert) =>
        alert.status === 'resolved'
          ? alert
          : { ...alert, severity: alert.occurrenceCount >= threshold ? ('critical' as const) : ('warning' as const) },
      );
      return route.fulfill({ json: { policy: alertPolicy } });
    }
    const alertActionMatch = path.match(/^\/api\/automations\/alerts\/([^/]+)\/(ack|resolve)$/);
    if (alertActionMatch) {
      const [, id, action] = alertActionMatch;
      const alert = alerts.find((item) => item.id === id);
      if (!alert) return route.fulfill({ status: 404, json: { error: '告警不存在', code: 'AUTOMATION_ALERT_NOT_FOUND' } });
      if (action === 'ack') {
        if (alert.status === 'resolved') {
          return route.fulfill({ status: 409, json: { error: '告警已解决', code: 'AUTOMATION_ALERT_RESOLVED' } });
        }
        alert.status = 'acknowledged';
        alert.acknowledgedAt = Date.now();
      } else {
        alert.status = 'resolved';
        alert.resolvedAt = Date.now();
        alert.resolutionNote = typeof body?.note === 'string' && body.note.trim() ? body.note.trim() : '手动标记已解决';
      }
      return route.fulfill({ json: { alert: { ...alert } } });
    }
    if (path === '/api/automations/export' && method === 'GET') {
      const exported = {
        format: 'maharness.automation.bundle',
        version: 1,
        exportedAt: Date.now(),
        automations: automations.map((item) => ({
          id: item.id,
          name: item.name,
          prompt: item.prompt,
          trigger: item.trigger,
          deliveryPolicy: item.deliveryPolicy ?? 'inherit',
          retryPolicy: item.retryPolicy,
          misfireGraceMs: item.misfireGraceMs,
          overlapPolicy: item.overlapPolicy ?? 'skip',
          materials: item.materials ?? [],
        })),
        integrity: { algorithm: 'sha256', digest: 'e2e-checksum' },
      };
      return route.fulfill({
        contentType: 'application/json; charset=utf-8',
        headers: {
          'Content-Disposition': 'attachment; filename="maharness-automations-2026-12-27.json"',
          'X-Automation-Export-Format': 'json',
        },
        body: JSON.stringify(exported),
      });
    }
    if ((path === '/api/automations/import/preview' || path === '/api/automations/import') && method === 'POST') {
      const bundle = (body?.bundle ?? {}) as { format?: string; version?: number; automations?: Record<string, unknown>[] };
      const strategy = (body?.strategy as string | undefined) ?? 'skip';
      const resolutions = (body?.resolutions ?? {}) as Record<string, string>;
      const planItems = (bundle.automations ?? []).map((incoming) => {
        const id = String(incoming.id ?? '');
        const existing = automations.find((item) => item.id === id);
        const defaultAction = existing ? (strategy === 'overwrite' ? 'replace' : strategy === 'copy' ? 'copy' : 'skip') : 'add';
        return {
          incoming,
          sourceId: id,
          name: String(incoming.name ?? ''),
          kind: existing ? ('conflict' as const) : ('new' as const),
          action: (resolutions[id] ?? defaultAction) as 'add' | 'skip' | 'replace' | 'copy',
          existingId: existing?.id,
          existingName: existing?.name,
          warnings: [],
        };
      });
      if (path.endsWith('/preview')) {
        const count = (action: string) => planItems.filter((item) => item.action === action).length;
        return route.fulfill({
          json: {
            format: bundle.format ?? 'maharness.automation.bundle',
            version: bundle.version ?? 1,
            strategy,
            items: planItems.map(({ incoming: _incoming, ...item }) => item),
            counts: { add: count('add'), replace: count('replace'), copy: count('copy'), skip: count('skip') },
            warnings: ['导入项将作为待确认草稿'],
            requiresConfirmation: true,
          },
        });
      }
      let added = 0;
      let replaced = 0;
      let copied = 0;
      let skipped = 0;
      const applied: { id: string; sourceId: string; name: string; action: string }[] = [];
      for (const item of planItems) {
        const base = makeAutomation(item.sourceId, {
          name: item.name,
          prompt: String(item.incoming.prompt ?? ''),
          trigger: item.incoming.trigger as AutomationTrigger,
          overlapPolicy: item.incoming.overlapPolicy as Automation['overlapPolicy'],
          state: 'draft',
          approval: 'pending',
          revision: 0,
        });
        if (item.action === 'skip') {
          skipped += 1;
          continue;
        }
        if (item.action === 'replace') {
          automations = automations.map((entry) => (entry.id === item.sourceId ? { ...base, id: entry.id } : entry));
          replaced += 1;
          applied.push({ id: item.sourceId, sourceId: item.sourceId, name: item.name, action: item.action });
        } else if (item.action === 'copy') {
          const newId = `${item.sourceId}-copy-${nextId++}`;
          automations = [...automations, { ...base, id: newId }];
          copied += 1;
          applied.push({ id: newId, sourceId: item.sourceId, name: item.name, action: item.action });
        } else {
          automations = automations.some((entry) => entry.id === item.sourceId)
            ? [...automations, { ...base, id: `${item.sourceId}-copy-${nextId++}` }]
            : [...automations, base];
          added += 1;
          applied.push({ id: base.id, sourceId: item.sourceId, name: item.name, action: item.action });
        }
      }
      return route.fulfill({
        json: {
          summary: { added, replaced, copied, skipped },
          automations: applied,
          warnings: [],
          requiresConfirmation: true,
        },
      });
    }

    if (path === '/api/automations' && method === 'GET') {
      return route.fulfill({ json: { automations, occurrences } });
    }
    if (path === '/api/automations' && method === 'POST') {
      const now = Date.now();
      const created: Automation = makeAutomation(`created-${nextId++}`, {
        name: String(body?.name ?? ''),
        prompt: String(body?.prompt ?? ''),
        trigger: body?.trigger as AutomationTrigger,
        deliveryPolicy: body?.deliveryPolicy as string | undefined,
        retryPolicy: body?.retryPolicy as Automation['retryPolicy'],
        misfireGraceMs: body?.misfireGraceMs as number | undefined,
        overlapPolicy: body?.overlapPolicy as Automation['overlapPolicy'],
        state: 'draft',
        approval: 'pending',
        revision: 0,
        createdAt: now,
        updatedAt: now,
      });
      automations = [...automations, created];
      return route.fulfill({ json: { automation: created } });
    }

    const cancelMatch = path.match(/^\/api\/automations\/([^/]+)\/runs\/([^/]+)\/cancel$/);
    if (cancelMatch) {
      const [, id, runId] = cancelMatch;
      occurrences = occurrences.map((item) =>
        item.automationId === id && item.runId === runId
          ? { ...item, state: 'cancelled' as const, run: item.run ? { ...item.run, status: 'cancelled' } : item.run }
          : item,
      );
      return route.fulfill({ json: { occurrence: occurrences.find((item) => item.runId === runId), run: { status: 'cancelled' } } });
    }

    const actionMatch = path.match(/^\/api\/automations\/([^/]+)\/(confirm|pause|resume|run)$/);
    if (actionMatch) {
      const [, id, action] = actionMatch;
      const target = automations.find((item) => item.id === id);
      if (!target) return route.fulfill({ status: 404, json: { error: 'not found' } });
      if (action === 'run') {
        const created = makeOccurrence(`occ-run-${nextId++}`, id, {
          state: 'running',
          dueAt: Date.now(),
          runId: `run-${nextId}`,
          run: { status: 'running', sessionId: 'task-session' },
        });
        occurrences = [created, ...occurrences];
        return route.fulfill({ json: { occurrence: created } });
      }
      const patch: Partial<Automation> =
        action === 'confirm' ? { state: 'active', approval: 'approved' } : action === 'pause' ? { state: 'paused' } : { state: 'active' };
      const updated = { ...target, ...patch, revision: target.revision + 1 };
      automations = automations.map((item) => (item.id === id ? updated : item));
      return route.fulfill({ json: { automation: updated } });
    }

    const itemMatch = path.match(/^\/api\/automations\/([^/]+)$/);
    if (itemMatch) {
      const id = itemMatch[1];
      const target = automations.find((item) => item.id === id);
      if (!target) return route.fulfill({ status: 404, json: { error: 'not found' } });
      if (method === 'DELETE') {
        automations = automations.filter((item) => item.id !== id);
        return route.fulfill({ json: { ok: true } });
      }
      const patch = (body?.patch ?? {}) as Partial<Automation>;
      const updated = { ...target, ...patch, revision: target.revision + 1 };
      automations = automations.map((item) => (item.id === id ? updated : item));
      return route.fulfill({ json: { automation: updated } });
    }
    return route.fallback();
  });
  return { calls };
}

async function openAutomations(page: Page) {
  await page.getByRole('button', { name: '自动化', exact: true }).click();
  await expect(page.getByTestId('automations-view')).toBeVisible();
}

async function checkAccessibility(page: Page) {
  await expect
    .poll(() =>
      page
        .locator('[data-sonner-toast][data-removed="false"]')
        .evaluateAll((elements) => elements.every((element) => getComputedStyle(element).opacity === '1')),
    )
    .toBe(true);
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const result = await (
      window as unknown as {
        axe: { run(): Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
      }
    ).axe.run();
    return result.violations
      .filter((item) => item.impact === 'critical' || item.impact === 'serious')
      .map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target }) => target) }));
  });
  expect(violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('值守时刻表按状态与下一班排序，操作走真实接口契约', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  const { calls } = routeAutomations(page, scheduleData());
  await openAutomations(page);

  const view = page.getByTestId('automations-view');
  await expect(view).toContainText('我的自动化');
  await expect(view).toContainText('值守中 2 · 待确认 1 · 已暂停 1');
  const nextShift = page.getByTestId('automation-next-shift');
  await expect(nextShift).toContainText('下一班');
  await expect(nextShift).toContainText('文献更新盯梢');
  expect(
    await page.getByTestId('automation-row').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-automation-id'))),
  ).toEqual(['pending-weekly', 'active-early', 'active-late', 'paused-file']);

  const pendingRow = page.locator('[data-automation-id="pending-weekly"]');
  await expect(pendingRow).toContainText('待确认');
  await expect(pendingRow).toContainText('每周一');
  await expect(pendingRow).toContainText('09:00');
  const earlyRow = page.locator('[data-automation-id="active-early"]');
  await expect(earlyRow).toContainText('已启用');
  await expect(earlyRow).toContainText('example.com');
  await expect(earlyRow).toContainText('失败重试 3 次（1 分钟 × 2 退避） · 1 小时内可补跑');
  await expect(earlyRow.getByRole('button', { name: '立即运行' })).toBeVisible();
  const lateRow = page.locator('[data-automation-id="active-late"]');
  await expect(lateRow).toContainText('随时');

  const history = page.getByTestId('automation-history-active-early');
  await expect(history).toContainText('执行履历 · 3 次');
  await expect(history).not.toHaveAttribute('open', '');
  await history.locator('summary').click();
  await expect(history).toContainText('模型超时');
  await expect(history).toContainText('运行记录已删除');
  await history.getByRole('button', { name: '停止本次' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已请求停止本次运行' })).toBeVisible();
  expect(calls.find((call) => call.method === 'POST' && call.path.endsWith('/runs/run-1/cancel'))).toBeTruthy();

  await lateRow.getByRole('button', { name: '暂停' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已暂停' }).first()).toBeVisible();
  expect(calls.find((call) => call.path === '/api/automations/active-late/pause')?.body).toEqual({ revision: 5 });
  await expect(lateRow.getByRole('button', { name: '恢复' })).toBeVisible();
  await lateRow.getByRole('button', { name: '恢复' }).click();
  expect(calls.find((call) => call.path === '/api/automations/active-late/resume')?.body).toEqual({ revision: 6 });

  await pendingRow.getByRole('button', { name: '确认', exact: true }).click();
  expect(calls.find((call) => call.path === '/api/automations/pending-weekly/confirm')?.body).toEqual({ revision: 3 });
  await expect(pendingRow).toContainText('已启用');

  await earlyRow.getByRole('button', { name: '立即运行' }).click();
  expect(calls.find((call) => call.path === '/api/automations/active-early/run')?.body).toEqual({ revision: 7 });
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已创建运行' })).toBeVisible();

  const pausedRow = page.locator('[data-automation-id="paused-file"]');
  await pausedRow.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '取消', exact: true }).click();
  await expect(pausedRow).toHaveCount(0);
  expect(calls.find((call) => call.method === 'DELETE' && call.path === '/api/automations/paused-file')?.body).toEqual({ revision: 2 });
});

test('空态模板签预填起草台，校验缺失项并支持新建与修改', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  const { calls } = routeAutomations(page, { automations: [], occurrences: [] });
  await openAutomations(page);

  await expect(page.getByTestId('automation-empty')).toContainText('时刻表还是空白');
  await expect(page.getByTestId('automation-draft-preview')).toContainText('选一个运行时间');
  await expect(page.getByTestId('automation-draft')).toContainText('还差：名称、要执行的任务、运行时间');
  await expect(page.getByRole('button', { name: '创建自动化', exact: true })).toBeDisabled();

  await page.getByRole('button', { name: /每天晚间收尾/ }).click();
  await expect(page.getByLabel('名称')).toHaveValue('每天晚间收尾');
  await expect(page.getByLabel('要执行的任务')).toHaveValue('回顾今天的实验记录与待办，整理明天的重点。');
  await expect(page.getByTestId('automation-draft-preview')).toContainText('每天 21:00');
  await page.getByRole('combobox', { name: '失败重试次数' }).click();
  await page.getByRole('option', { name: '最多 3 次' }).click();
  await page.getByLabel('首次重试等待（秒）').fill('30');
  await page.getByLabel('退避倍率').fill('2.5');
  await page.getByRole('combobox', { name: '补跑窗口' }).click();
  await page.getByRole('option', { name: '1 小时' }).click();
  await expect(page.getByRole('button', { name: '创建自动化', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '创建自动化', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '自动化已保存' })).toBeVisible();
  const posted = calls.find((call) => call.method === 'POST' && call.path === '/api/automations');
  expect(posted?.body).toMatchObject({
    name: '每天晚间收尾',
    trigger: { type: 'schedule', recurrence: 'daily', time: '21:00' },
    retryPolicy: { maxAttempts: 3, backoffMs: 30_000, backoffMultiplier: 2.5 },
    misfireGraceMs: 3_600_000,
  });
  const row = page.getByTestId('automation-row').filter({ hasText: '每天晚间收尾' });
  await expect(row).toContainText('待确认');

  await row.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '修改', exact: true }).click();
  await expect(page.getByTestId('automation-draft-title')).toHaveText('修改自动化');
  await expect(page.getByLabel('名称')).toHaveValue('每天晚间收尾');
  await expect(page.getByRole('combobox', { name: '失败重试次数' })).toContainText('最多 3 次');
  await expect(page.getByLabel('首次重试等待（秒）')).toHaveValue('30');
  await expect(page.getByLabel('退避倍率')).toHaveValue('2.5');
  await expect(page.getByRole('combobox', { name: '补跑窗口' })).toContainText('1 小时');
  await page.getByLabel('名称').fill('每天晚间收尾（修订）');
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '自动化已更新，请检查确认状态' })).toBeVisible();
  const patched = calls.find((call) => call.method === 'PATCH' && call.path === '/api/automations/created-1');
  expect(patched?.body).toMatchObject({
    revision: 0,
    patch: {
      name: '每天晚间收尾（修订）',
      retryPolicy: { maxAttempts: 3, backoffMs: 30_000, backoffMultiplier: 2.5 },
      misfireGraceMs: 3_600_000,
    },
  });

  await page.getByRole('button', { name: '新建自动化', exact: true }).click();
  await expect(page.getByTestId('automation-draft-title')).toHaveText('新建自动化');
  await expect(page.getByLabel('名称')).toHaveValue('');
  await expect(page.locator('#automation-name')).toBeFocused();
});

test('等待重试在履历中展示尝试次数、下次重试时间与失败原因', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  const data = scheduleData();
  data.occurrences = [
    makeOccurrence('occ-retry', 'active-early', {
      state: 'retrying',
      attempts: 2,
      nextRetryAt: Date.now() + 120_000,
      reason: '第 2/3 次尝试失败：模型超时；2 分钟后自动重试',
      run: { status: 'failed', sessionId: 'task-session', error: '模型超时' },
    }),
    ...data.occurrences,
  ];
  await routeAutomations(page, data);
  await openAutomations(page);
  const history = page.getByTestId('automation-history-active-early');
  await history.locator('summary').click();
  await expect(history).toContainText('等待重试');
  await expect(history).toContainText('第 2 次尝试');
  await expect(history).toContainText('下次重试');
  await expect(history).toContainText('第 2/3 次尝试失败：模型超时；2 分钟后自动重试');
});

test('加载骨架、错误重试与恢复状态', async ({ page }) => {
  await setupTaskPage(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let failing = true;
  await page.route('**/api/automations', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    if (failing) {
      await gate;
      return route.fulfill({ status: 503, json: { error: '自动化服务不可用' } });
    }
    return route.fulfill({ json: { automations: [], occurrences: [] } });
  });
  await page.getByRole('button', { name: '自动化', exact: true }).click();
  await expect(page.getByTestId('automations-loading')).toBeVisible();
  release();
  await expect(page.getByTestId('automations-error')).toContainText('自动化暂时不可用');
  await expect(page.getByTestId('automations-error')).toContainText('自动化服务不可用');
  failing = false;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByTestId('automations-view')).toBeVisible();
  await expect(page.getByTestId('automation-empty')).toBeVisible();
});

test('失败告警中心：聚合展示、确认、填写说明解决与严重阈值保存', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  const now = Date.now();
  const data = scheduleData();
  const alerts: AutomationAlert[] = [
    {
      id: 'alert-1',
      automationId: 'active-early',
      automationName: '文献更新盯梢',
      status: 'open',
      severity: 'warning',
      occurrenceCount: 2,
      firstSeenAt: now - 3_600_000,
      lastSeenAt: now - 600_000,
      message: '模型超时，连续失败 2 次',
      lastOccurrenceId: 'occ-failed',
    },
    {
      id: 'alert-2',
      automationId: 'active-late',
      automationName: '组会前检查清单',
      status: 'resolved',
      severity: 'warning',
      occurrenceCount: 1,
      firstSeenAt: now - 7_200_000,
      lastSeenAt: now - 7_000_000,
      resolvedAt: now - 6_000_000,
      resolutionNote: '已恢复供应商',
      message: '旧失败已恢复',
    },
  ];
  const { calls } = routeAutomations(page, { ...data, alerts, alertPolicy: 3 });
  await openAutomations(page);

  const panel = page.getByTestId('automation-alerts');
  await expect(panel).toHaveAttribute('open', '');
  await expect(page.getByTestId('automation-alerts-summary')).toHaveText('未解决 1');
  const row = page.getByTestId('automation-alert-alert-1');
  await expect(row).toContainText('警告');
  await expect(row).toContainText('待处理');
  await expect(row).toContainText('文献更新盯梢');
  await expect(row).toContainText('连续失败 2 次');
  await expect(row).toContainText('模型超时，连续失败 2 次');
  await expect(page.getByTestId('automation-alert-alert-2')).toHaveCount(0);

  await panel.getByRole('button', { name: '全部 2', exact: true }).click();
  const resolvedRow = page.getByTestId('automation-alert-alert-2');
  await expect(resolvedRow).toContainText('已解决');
  await expect(resolvedRow).toContainText('说明：已恢复供应商');
  await panel.getByRole('button', { name: '未解决 1', exact: true }).click();

  await row.getByRole('button', { name: '确认告警', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '告警已确认' })).toBeVisible();
  expect(calls.find((call) => call.path === '/api/automations/alerts/alert-1/ack')?.method).toBe('POST');
  await expect(row).toContainText('已确认');
  await expect(row.getByRole('button', { name: '确认告警', exact: true })).toHaveCount(0);

  await row.getByRole('button', { name: '标记已解决', exact: true }).click();
  await row.getByLabel('解决说明（可选）').fill('已调整模型供应商');
  await row.getByRole('button', { name: '确认解决', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '告警已标记解决' })).toBeVisible();
  expect(calls.find((call) => call.path === '/api/automations/alerts/alert-1/resolve' && call.method === 'POST')?.body).toEqual({
    note: '已调整模型供应商',
  });
  await expect(page.getByTestId('automation-alert-alert-1')).toHaveCount(0);
  await expect(page.getByTestId('automation-alerts-summary')).toHaveText('未解决 0');

  const threshold = panel.getByLabel('严重告警阈值');
  await threshold.fill('5');
  await panel.getByRole('button', { name: '保存阈值', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '告警策略已更新' })).toBeVisible();
  expect(calls.find((call) => call.path === '/api/automations/alerts/policy' && call.method === 'PUT')?.body).toEqual({
    criticalThreshold: 5,
  });
  await expect(threshold).toHaveValue('5');
});

test('并发排队：履历展示排队状态，起草台可选排队策略', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  const data = scheduleData();
  data.occurrences = [
    makeOccurrence('occ-queued', 'active-early', {
      state: 'queued',
      reason: 'manual',
      dueAt: Date.now() - 30_000,
    }),
    ...data.occurrences,
  ];
  const { calls } = routeAutomations(page, data);
  await openAutomations(page);

  const history = page.getByTestId('automation-history-active-early');
  await history.locator('summary').click();
  await expect(history).toContainText('排队中');
  await expect(history).toContainText('排队等前一次运行结束后开始（manual）');

  await page.getByRole('button', { name: '新建自动化', exact: true }).click();
  await page.getByLabel('名称').fill('排队任务');
  await page.getByLabel('要执行的任务').fill('当前运行结束后再检查一次');
  await page.getByRole('combobox', { name: '触发方式' }).click();
  await page.getByRole('option', { name: '手动运行' }).click();
  await page.getByRole('combobox', { name: '并发运行策略' }).click();
  await page.getByRole('option', { name: '排队一次，当前运行结束后自动开始' }).click();
  await page.getByRole('button', { name: '创建自动化', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '自动化已保存' })).toBeVisible();
  expect(calls.find((call) => call.method === 'POST' && call.path === '/api/automations')?.body).toMatchObject({
    name: '排队任务',
    trigger: { type: 'manual' },
    overlapPolicy: 'queue',
  });
  const row = page.getByTestId('automation-row').filter({ hasText: '排队任务' });
  await expect(row).toContainText('待确认');
  await expect(row).toContainText('并发：排队一次');
});

test('自动化导出导入：下载校验包、预览逐项决策并强制进入待确认草稿', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  const { calls } = routeAutomations(page, scheduleData());
  await openAutomations(page);

  const bar = page.getByTestId('automation-portability-bar');
  const downloadPromise = page.waitForEvent('download');
  await bar.getByRole('button', { name: '导出全部自动化', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('maharness-automations-2026-12-27.json');
  const exportedText = readFileSync(await download.path(), 'utf8');
  const exported = JSON.parse(exportedText) as { format: string; automations: unknown[] };
  expect(exported.format).toBe('maharness.automation.bundle');
  expect(exported.automations).toHaveLength(4);
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已导出 maharness-automations-2026-12-27.json' })).toBeVisible();

  await bar.getByRole('button', { name: '导入自动化…', exact: true }).click();
  const dialog = page.getByTestId('automation-import-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('导入内容').fill(exportedText);
  await dialog.getByRole('combobox', { name: '导入策略' }).click();
  await page.getByRole('option', { name: '覆盖已有项' }).click();
  await dialog.getByRole('button', { name: '预览导入', exact: true }).click();
  await expect(dialog).toContainText('共 4 项');
  await expect(dialog).toContainText('所有新增、替换或复制的自动化都会进入「待确认」草稿');
  const earlyItem = dialog.getByTestId('automation-import-item-active-early');
  await expect(earlyItem).toContainText('冲突');
  await expect(earlyItem).toContainText('已有项：文献更新盯梢');
  await earlyItem.getByRole('combobox', { name: '导入决策：文献更新盯梢' }).click();
  await page.getByRole('option', { name: '复制为新项', exact: true }).click();
  await expect.poll(() => calls.filter((call) => call.path === '/api/automations/import/preview').length).toBeGreaterThanOrEqual(2);
  expect(calls.filter((call) => call.path === '/api/automations/import/preview').at(-1)?.body).toMatchObject({
    strategy: 'overwrite',
    resolutions: { 'active-early': 'copy' },
  });
  await expect(earlyItem).toContainText('复制为新项');
  await dialog.getByRole('button', { name: '确认导入', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '导入项均为待确认草稿' })).toBeVisible();
  await expect(page.getByTestId('automation-import-dialog')).toHaveCount(0);
  expect(calls.find((call) => call.path === '/api/automations/import')?.body).toMatchObject({
    strategy: 'overwrite',
    resolutions: { 'active-early': 'copy' },
  });
  await expect(page.getByTestId('automation-row')).toHaveCount(5);
  const copied = page.locator('[data-automation-id="active-early-copy-1"]');
  await expect(copied).toContainText('待确认');
  await expect(copied).toContainText('文献更新盯梢');
});

test('响应式、明暗主题与可访问性通过，并保留多视口截图', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  routeAutomations(page, scheduleData());
  await openAutomations(page);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('automations-1440-light.png') });
  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(300);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('automations-1440-dark.png') });
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark');
    document.documentElement.dataset.theme = 'light';
  });
  await page.waitForTimeout(300);
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByTestId('automations-view')).toBeVisible();
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('automations-768.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('automations-view')).toBeVisible();
  const scheduleBox = await page.getByTestId('automation-schedule').boundingBox();
  const draftBox = await page.getByTestId('automation-draft').boundingBox();
  expect(scheduleBox?.y ?? 0).toBeLessThan(draftBox?.y ?? 0);
  await checkAccessibility(page);
  await page.screenshot({ path: testInfo.outputPath('automations-390.png') });
});
