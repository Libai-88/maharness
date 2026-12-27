import { expect, test, type Page } from '@playwright/test';
import { setupTaskPage } from './run-fixture';

interface CapturedCall {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

async function setupWave55Routes(page: Page) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  const calls: CapturedCall[] = [];
  let snoozed = false;
  let retried = false;

  await page.route('**/api/automations/notify/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    const body = method === 'GET' ? {} : ((req.postDataJSON() ?? {}) as Record<string, unknown>);
    if (method !== 'GET') calls.push({ method, path, body });
    if (path.endsWith('/retry')) {
      retried = true;
      return route.fulfill({ json: { delivery: { id: 'del-deg', state: 'delivered' } } });
    }
    if (path.endsWith('/test')) return route.fulfill({ json: { ok: true } });
    if (path.endsWith('/channels') && method === 'POST') {
      return route.fulfill({ status: 200, json: { channel: { id: 'ch-new', name: body.name, kind: body.kind } } });
    }
    if (path.endsWith('/silences') && method === 'POST') {
      return route.fulfill({ status: 201, json: { silence: { id: 'sil-new', ...body } } });
    }
    if (path.endsWith('/policy') && method === 'PUT') return route.fulfill({ json: { policy: body } });
    if (path.endsWith('/channels')) {
      return route.fulfill({
        json: {
          channels: [
            {
              id: 'ch-1',
              name: '飞书值守群',
              kind: 'im',
              enabled: true,
              url: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
              hasSecret: true,
            },
          ],
        },
      });
    }
    if (path.endsWith('/policy')) {
      return route.fulfill({
        json: {
          policy: {
            enabled: true,
            defaultChannelIds: ['ch-1'],
            inhibitCritical: true,
            sendResolved: true,
            escalateAfterMinutes: 30,
            groupIntervalMs: 0,
            maxAttempts: 3,
            retryBaseMs: 2000,
            timeoutMs: 10000,
            quietHours: { enabled: true, start: '23:00', end: '07:30', timeZone: 'Asia/Shanghai', suppressCritical: false },
          },
        },
      });
    }
    if (path.endsWith('/silences')) return route.fulfill({ json: { silences: [] } });
    if (path.endsWith('/deliveries')) {
      return route.fulfill({
        json: {
          deliveries: retried
            ? [
                {
                  id: 'del-deg',
                  channelId: 'ch-1',
                  channelName: '飞书值守群',
                  kind: 'im',
                  title: '严重告警',
                  state: 'delivered',
                  attempts: 1,
                  updatedAt: Date.now(),
                },
              ]
            : [
                {
                  id: 'del-deg',
                  channelId: 'ch-1',
                  channelName: '飞书值守群',
                  kind: 'im',
                  title: '严重告警',
                  state: 'degraded',
                  attempts: 3,
                  lastError: 'HTTP 500',
                  updatedAt: Date.now(),
                },
              ],
        },
      });
    }
    return route.fallback();
  });

  await page.route(/\/api\/workbench\/reminders/, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/workbench/reminders/snooze') {
      calls.push({ method: 'POST', path: '/api/workbench/reminders/snooze', body: route.request().postDataJSON() });
      snoozed = true;
      return route.fulfill({ json: { itemId: 'rem-1', snoozeUntil: Date.now() + 900_000 } });
    }
    return route.fulfill({
      json: {
        items: snoozed
          ? []
          : [
              {
                item: { id: 'rem-1', title: '核对季度配方复核', due: '2026-12-28', dueTime: '08:30' },
                dueAt: Date.now() - 3600_000,
                overdueMinutes: 90,
                level: 'critical',
                state: 'overdue',
              },
            ],
        counts: snoozed ? { total: 0, overdue: 0, critical: 0, dueSoon: 0 } : { total: 1, overdue: 1, critical: 1, dueSoon: 0 },
      },
    });
  });

  await page.route('**/api/items/projects/*/archive', async (route) => {
    calls.push({ method: 'POST', path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    return route.fulfill({ json: { project: { id: 'p-1', status: 'done' }, archivedCount: 2 } });
  });

  await page.goto('/');
  return { calls };
}

test('自动化外部通知面板：展开、降级徽标与重发、测试渠道、新增维护静默与保存免打扰策略', async ({ page }) => {
  const { calls } = await setupWave55Routes(page);
  await page.getByRole('button', { name: '自动化', exact: true }).click();
  await expect(page.getByTestId('automations-view')).toBeVisible();
  await page.getByTestId('automation-notify-toggle').click();
  await expect(page.getByTestId('automation-notify-panel')).toContainText('飞书值守群');
  await expect(page.getByTestId('automation-notify-panel')).toContainText('降级待重发');

  await page.getByTestId('notify-retry-del-deg').click();
  await expect.poll(() => calls.some((c) => c.path.endsWith('/retry'))).toBe(true);

  await page.getByTestId('notify-test-ch-1').click();
  await expect.poll(() => calls.some((c) => c.path.endsWith('/channels/ch-1/test'))).toBe(true);

  await page.getByTestId('notify-silence-comment').fill('月末结账停跑维护');
  await page.getByTestId('notify-silence-add').click();
  await expect.poll(() => calls.find((c) => c.path.endsWith('/silences'))?.body.comment).toBe('月末结账停跑维护');

  await page.getByTestId('notify-policy-save').click();
  await expect.poll(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/policy'))).toBe(true);
});

test('工作台：到期提醒展示与延后 15 分钟即时移除，归档工具折叠展开与项目联动归档', async ({ page }) => {
  const { calls } = await setupWave55Routes(page);
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await expect(page.getByTestId('workbench-home')).toBeVisible();

  await expect(page.getByTestId('workbench-due-reminders')).toContainText('核对季度配方复核');
  await page.getByTestId('snooze-15-rem-1').click();
  await expect.poll(() => calls.find((c) => c.path === '/api/workbench/reminders/snooze')?.body.minutes).toBe(15);
  await expect(page.getByTestId('workbench-due-reminders')).toHaveCount(0);

  await page.getByTestId('wb-batch-tools-toggle').click();
  await expect(page.getByTestId('wb-archive-section')).toBeVisible();
  const hasProjects = (await page.getByTestId('wb-archive-project').locator('option').count()) > 0;
  if (hasProjects) {
    await page.getByTestId('wb-archive-submit').click();
    await expect.poll(() => calls.some((c) => c.path.startsWith('/api/items/projects/') && c.path.endsWith('/archive'))).toBe(true);
  }
});
