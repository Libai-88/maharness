import { expect, type Page, test } from '@playwright/test';
import { OBS_OTEL_CFG, observabilityMock } from './observability-fixture';

async function openObsTab(page: Page) {
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: '' });
    if (path === '/api/tool-ops/profiles') {
      return route.fulfill({
        json: {
          ok: true,
          profiles: [
            {
              name: 'bash',
              pluginId: 'shell',
              calls: 4,
              okCalls: 3,
              errorCalls: 1,
              cancelledCalls: 0,
              failureRatePct: 25,
              avgMs: 40,
              p50Ms: 30,
              p95Ms: 90,
              maxMs: 120,
              tokensIn: 50,
              tokensOut: 10,
              costUsd: 0.002,
              disabled: false,
            },
          ],
          disabled: [],
        },
      });
    }
    const mock = observabilityMock(path, req.method(), (req.postDataJSON() as Record<string, unknown> | null) ?? {});
    if (mock !== undefined) return route.fulfill({ json: mock });
    return route.continue();
  });
  await page.goto('/');
  const settingsBtn = page.getByRole('button', { name: '设置', exact: true });
  if (await settingsBtn.isVisible()) await settingsBtn.click();
  else {
    await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
    await settingsBtn.click();
  }
  await page.getByRole('tab', { name: '观测与成本', exact: true }).click();
  await expect(page.getByRole('heading', { name: '观测与成本', level: 1 })).toBeVisible();
}

test('观测与成本面板：工具禁用、OTel 热配置、预算忽略、归因导出与插件重启全链路', async ({ page }) => {
  const writes: { path: string; body: unknown }[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'GET') writes.push({ path: new URL(req.url()).pathname, body: req.postDataJSON() });
  });
  await openObsTab(page);

  const toolsCard = page.getByTestId('tool-profiles-card');
  await toolsCard.getByRole('button', { name: '禁用', exact: true }).click();
  await expect.poll(() => writes.filter((w) => w.path === '/api/tool-ops/disabled').length).toBe(1);
  expect(writes.find((w) => w.path === '/api/tool-ops/disabled')?.body).toEqual({ disabled: ['bash'] });

  const otelCard = page.getByTestId('otel-config-card');
  await otelCard.getByRole('button', { name: '全量采样' }).click();
  await otelCard.locator('#otel-ratio').fill('0.8');
  await otelCard.getByRole('button', { name: '保存并热生效' }).click();
  await expect.poll(() => writes.filter((w) => w.path === '/api/observability/otel' && w.body).length).toBe(1);
  const otelBody = writes.find((w) => w.path === '/api/observability/otel')?.body as Record<string, unknown>;
  expect(otelBody.sampling).toBe('always_on');
  expect(otelBody.samplingRatio).toBe(0.8);
  expect(otelBody.headers).toEqual(OBS_OTEL_CFG.headers);
  await otelCard.getByRole('button', { name: '立即 Flush' }).click();
  await expect.poll(() => writes.some((w) => w.path === '/api/observability/otel/flush')).toBe(true);

  const budgetCard = page.getByTestId('cost-budget-card');
  await budgetCard.getByRole('button', { name: '忽略告警' }).click();
  await expect.poll(() => writes.some((w) => w.path === '/api/observability/budget/dismiss')).toBe(true);
  await budgetCard.getByRole('button', { name: '按供应商' }).click();
  const downloadPromise = page.waitForEvent('download');
  await budgetCard.getByRole('button', { name: /导出归因 CSV/ }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toContain('maharness-cost');

  await expect(page.getByTestId('cache-diagnostics-card')).toContainText('可避免');
  const rateLimitCard = page.getByTestId('provider-rate-limit-card');
  await expect(rateLimitCard).toContainText('magpie');
  await expect(rateLimitCard).toContainText('429 命中 2 次 · 5xx 1 次 · 退避 2 次');
  await expect(rateLimitCard).toContainText('429 Too Many Requests');
  const subagentCard = page.getByTestId('subagent-cost-card');
  await expect(subagentCard).toContainText('父任务 · run:demo-run');
  await expect(subagentCard).toContainText('梳理模块依赖');
  await expect(subagentCard).toContainText('引擎:claude-code');
  await expect(subagentCard).toContainText('$0.0123');
  await expect(page.getByTestId('plugin-ops-card')).toBeVisible();
  await page.getByTestId('plugin-ops-card').getByRole('button', { name: '重启', exact: true }).click();
  await expect.poll(() => writes.some((w) => w.path === '/api/observability/plugin-ops/demo-agent/restart')).toBe(true);
});
