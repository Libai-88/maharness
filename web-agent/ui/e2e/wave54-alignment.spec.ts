import { expect, test, type Page } from '@playwright/test';
import { setupTaskPage } from './run-fixture';
import { securityCenterFixture } from './security-fixture';

interface Mutation {
  method: string;
  path: string;
  body: Record<string, unknown>;
  query: Record<string, string>;
}

async function setupWave54(page: Page) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupTaskPage(page);
  const mutations: Mutation[] = [];
  const cardFilterApplied = false;
  let usageFilterApplied = false;
  const security = securityCenterFixture();

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const query: Record<string, string> = {};
    url.searchParams.forEach((v, k) => {
      query[k] = v;
    });
    const body = method === 'GET' ? {} : ((req.postDataJSON() ?? {}) as Record<string, unknown>);

    if (path.startsWith('/api/cards/history')) {
      if (method !== 'GET') mutations.push({ method, path, body, query });
      if (path === '/api/cards/history/expire') return route.fulfill({ json: { ok: true, expired: 1 } });
      if (path === '/api/cards/history/prune')
        return route.fulfill({ json: { ok: true, pruned: 3, cutoff: Date.now() - 30 * 86_400_000 } });
      const allCards = [
        {
          id: 'hc_1',
          kind: 'question',
          status: 'answered',
          title: '历史环境确认',
          body: 'Python 版本',
          createdAt: Date.now() - 10000,
          expiresAt: Date.now() + 10000,
        },
        {
          id: 'hc_2',
          kind: 'approval',
          status: 'approved',
          title: '合并分支审批',
          body: 'feat/login → main',
          createdAt: Date.now() - 5000,
          expiresAt: Date.now() + 10000,
        },
      ];
      const filtered = query.q ? allCards.filter((c) => c.title.includes(query.q)) : allCards;
      return route.fulfill({
        json: {
          cards: filtered,
          total: filtered.length,
          nextBefore: null,
          statusCounts: { pending: 2, answered: 1, approved: 1 },
          ...(query.q ? { qApplied: true } : {}),
        },
      });
    }

    if (path === '/api/security/center') return route.fulfill({ json: security.center });
    if (path === '/api/security/secrets') return route.fulfill({ json: security.secrets });
    if (path === '/api/security/audit') return route.fulfill({ json: security.auditPage });
    if (path === '/api/security/secrets/usage') {
      if (query.secretRef) usageFilterApplied = true;
      return route.fulfill({
        json: {
          events: [
            {
              id: 101,
              occurredAt: Date.now() - 5000,
              object: 'vault:github.token',
              subject: 'coding-push',
              reason: '{"codingSessionId":"cs_wave54"}',
            },
          ],
          total: 1,
        },
      });
    }
    if (path === '/api/security/audit/retention' || path.startsWith('/api/security/audit/retention/')) {
      if (method !== 'GET') mutations.push({ method, path, body, query });
      if (path.endsWith('/prune')) return route.fulfill({ json: { ok: true, deleted: 7, remaining: 23, policy: body.policy } });
      if (path.endsWith('/preview')) {
        return route.fulfill({
          json: {
            policy: body,
            preview: { totalBefore: 50, byAge: 7, byOverflow: 0, totalToDelete: 7, remainingAfter: 43 },
          },
        });
      }
      if (method === 'PUT') return route.fulfill({ json: { ok: true, policy: body } });
      return route.fulfill({
        json: {
          policy: { retentionDays: 90, maxRows: 10000 },
          preview: { totalBefore: 50, byAge: 2, byOverflow: 0, totalToDelete: 2, remainingAfter: 48 },
        },
      });
    }

    return route.fallback();
  });

  await page.goto('/');
  return {
    mutations,
    isCardFilterApplied: () => cardFilterApplied,
    isUsageFilterApplied: () => usageFilterApplied,
  };
}

test('工作台卡片历史中心：展开、关键字查询与两类清理操作实机链路', async ({ page }) => {
  const { mutations } = await setupWave54(page);
  await page.getByRole('button', { name: '工作台', exact: true }).click();
  await expect(page.getByTestId('workbench-home')).toBeVisible();
  await page.getByTestId('card-history-toggle').click();
  await expect(page.getByTestId('card-history-item-hc_1')).toBeVisible();
  await expect(page.getByTestId('card-history-status-hc_1')).toContainText('已回答');

  await page.getByTestId('card-history-search').fill('合并');
  await page.getByTestId('card-history-submit').click();
  await expect(page.getByTestId('card-history-item-hc_1')).toBeHidden();

  await page.getByTestId('card-history-expire').click();
  await expect.poll(() => mutations.some((m) => m.path === '/api/cards/history/expire')).toBe(true);

  page.once('dialog', (d) => void d.accept());
  await page.getByTestId('card-history-prune').click();
  await expect.poll(() => mutations.some((m) => m.path === '/api/cards/history/prune')).toBe(true);
});

test('安全中心：密钥使用追溯过滤与审计保留策略预览/保存/立即清理实机链路', async ({ page }) => {
  const { mutations, isUsageFilterApplied } = await setupWave54(page);
  const settingsBtn = page.getByRole('button', { name: '设置', exact: true });
  if (await settingsBtn.isVisible()) await settingsBtn.click();
  else {
    await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
  }
  await expect(page.getByRole('tab', { name: '通用', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '权限与审计', exact: true }).click();

  await expect(page.getByTestId('secret-usage-card')).toBeVisible();
  await page.getByTestId('secret-usage-ref').fill('github.token');
  await page.getByTestId('secret-usage-search').click();
  await expect.poll(isUsageFilterApplied).toBe(true);
  await expect(page.getByTestId('secret-usage-row-101')).toContainText('github.token');

  await expect(page.getByTestId('audit-retention-card')).toBeVisible();
  await page.getByTestId('audit-retention-days').fill('30');
  await page.getByTestId('audit-retention-preview-btn').click();
  await expect(page.getByTestId('audit-retention-preview')).toContainText('预计删除 7');

  await page.getByTestId('audit-retention-save').click();
  await expect
    .poll(() => mutations.some((m) => m.method === 'PUT' && m.path === '/api/security/audit/retention' && m.body.retentionDays === 30))
    .toBe(true);

  page.once('dialog', (d) => void d.accept());
  await page.getByTestId('audit-retention-prune').click();
  await expect.poll(() => mutations.some((m) => m.path === '/api/security/audit/retention/prune')).toBe(true);
});
