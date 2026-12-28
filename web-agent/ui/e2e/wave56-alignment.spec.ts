import { installRunMocks, mockTaskEvents, frames } from './run-fixture';
import { expect, test, type Page } from '@playwright/test';
import type { Message, Session } from '../src/types';

const session: Session = {
  id: 'wave56-sess',
  title: '计划编辑测试',
  model: 'demo',
  provider: 'demo',
  mode: 'normal',
  planPending: 0,
  archived: 0,
  pinned: 0,
  createdAt: 1,
  updatedAt: 1,
};

const messages: Message[] = [
  { id: 'w56-u1', sessionId: session.id, role: 'user', content: '制定一个发布计划', createdAt: 1 },
  { id: 'w56-a1', sessionId: session.id, role: 'assistant', content: '已创建计划。', createdAt: 2 },
];

const planPayload = {
  sessionId: session.id,
  objective: '发布 Wave 5.6',
  steps: [
    { id: 's1', title: '搜索工具外置', status: 'done' },
    { id: 's2', title: '计划编辑器', status: 'pending' },
  ],
  current: 1,
  completed: false,
  createdAt: 1,
  revision: 3,
  status: 'active',
};

interface PlanApiLog {
  put: Record<string, unknown>[];
  cancel: Record<string, unknown>[];
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function setup(page: Page, log: PlanApiLog, flags: { conflict: boolean }) {
  const eventsGate = gate();
  await installRunMocks(page);
  await page.route('**/api/sessions*', (route) => route.fulfill({ json: [session] }));
  await page.route('**/api/sessions/*/messages*', (route) => route.fulfill({ json: messages }));
  await page.route('**/api/sessions/*/checkpoint', (route) => route.fulfill({ json: { exists: false } }));
  await page.route('**/api/sessions/*/plan', (route) => route.fulfill({ json: { plan: null } }));
  await page.route('**/api/plugins/goal-plan/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET') return route.fulfill({ json: { plan: null } });
    if (url.pathname.endsWith('/reorder')) return route.fulfill({ json: { ok: true, plan: planPayload } });
    if (url.pathname.endsWith('/cancel')) {
      log.cancel.push(request.postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { ok: true, plan: { ...planPayload, status: 'cancelled', revision: 4 } } });
    }
    log.put.push(request.postDataJSON() as Record<string, unknown>);
    if (flags.conflict) {
      return route.fulfill({
        status: 409,
        json: {
          ok: false,
          code: 'PLAN_REVISION_CONFLICT',
          error: '计划已被他人或模型更新（期望 revision=3，当前=4），请刷新后重试',
          currentRevision: 4,
        },
      });
    }
    return route.fulfill({ json: { ok: true, plan: { ...planPayload, revision: 4 } } });
  });
  await page.route('**/api/approvals**', (route) =>
    route.fulfill({ json: route.request().method() === 'POST' ? { ok: true } : { pending: [] } }),
  );
  await page.route('**/api/providers', (route) =>
    route.fulfill({ json: [{ id: 'demo', label: '演示模型', model: 'demo', enabled: true, hasKey: true }] }),
  );
  await page.route('**/api/models', (route) =>
    route.fulfill({ json: [{ id: 'demo@demo', provider: 'demo', model: 'demo', label: '演示模型' }] }),
  );
  await page.route('**/api/events', async (route) => {
    await eventsGate.promise;
    await route.fulfill({
      contentType: 'text/event-stream',
      body: frames([['event', { type: 'plan.updated', data: planPayload }]]),
    });
  });
  await page.route('**/api/trace/stats', (route) => route.fulfill({ json: { trace: {}, cache: {}, l1Enabled: false } }));
  await page.route('**/api/commands/list', (route) => route.fulfill({ json: { commands: [] } }));
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  await expect(page.getByTestId('msg-bubble-assistant').last()).toBeVisible();
  return { releaseEvents: () => eventsGate.release() };
}

async function openPlanEditor(page: Page) {
  await mockTaskEvents(page, (route) => route.fulfill({ contentType: 'text/event-stream', body: frames([['start', { traceId: 'w56' }]]) }));
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  await input.fill('整理发布计划');
  await input.press('Enter');
  await expect(page.getByTestId('run-controls')).toBeVisible();
}

test('计划编辑器：带 revision 保存、409 冲突提示、二次确认取消', async ({ page }) => {
  const log: PlanApiLog = { put: [], cancel: [] };
  const flags = { conflict: false };
  const { releaseEvents } = await setup(page, log, flags);
  await openPlanEditor(page);
  releaseEvents();
  const detailsToggle = page.getByTestId('task-details-toggle');
  await expect(detailsToggle).toBeVisible();
  await detailsToggle.click();
  const goal = page.getByTestId('goal-plan');
  await expect(goal).toContainText('发布 Wave 5.6');
  await goal.getByRole('button').first().click();
  await expect(page.getByTestId('plan-editor-root')).toBeVisible();
  await page.getByTestId('plan-editor-toggle').click();
  const panel = page.getByTestId('plan-editor-panel');
  await expect(panel).toBeVisible();

  const stepInput = page.getByTestId('plan-step-input-2');
  await expect(stepInput).toHaveValue('计划编辑器');
  await stepInput.fill('计划编辑器（e2e 已改）');
  await page.getByTestId('plan-save-edit').click();
  await expect.poll(() => log.put.length).toBe(1);
  expect(log.put[0]).toMatchObject({ sessionId: 'wave56-sess', expectedRevision: 3, objective: '发布 Wave 5.6' });
  const steps = log.put[0]?.steps as { id?: string; title: string }[];
  expect(steps[1]?.title).toBe('计划编辑器（e2e 已改）');
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '计划已更新' })).toBeVisible();
  await expect(stepInput).toHaveValue('计划编辑器（e2e 已改）');

  flags.conflict = true;
  await stepInput.fill('计划编辑器（冲突草稿）');
  await page.getByTestId('plan-save-edit').click();
  await expect.poll(() => log.put.length).toBe(2);
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '保存冲突' })).toBeVisible();
  await expect(stepInput).toHaveValue('计划编辑器（冲突草稿）');

  await page.getByTestId('plan-cancel-btn').click();
  await page.getByLabel('取消原因').fill('需求变更');
  await page.getByTestId('plan-cancel-confirm').click();
  await expect.poll(() => log.cancel.length).toBe(1);
  expect(log.cancel[0]).toMatchObject({ sessionId: 'wave56-sess', reason: '需求变更', expectedRevision: 3 });
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '计划已取消' })).toBeVisible();
});
