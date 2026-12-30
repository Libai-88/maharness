import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

test('执行沙箱卡片连真实后端实机渲染，支持切级别、精确提权提交与审批闭环', async ({ page, request }) => {
  const isWin = process.platform === 'win32';
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '权限与审计', exact: true }).click();
  const card = page.getByTestId('execution-sandbox-card');
  await expect(card).toBeVisible();
  await expect(card.getByText(isWin ? '原生沙箱 helper 可用' : '沙箱 helper 未就绪')).toBeVisible();
  await expect(card.getByText(/当前：L1 Job 限额/)).toBeVisible();

  // 通过真实后端接口提交最小范围提权申请（request 继承 baseURL）
  const targetPath = isWin ? 'D:\\Temp\\mh-e2e-demo-report.md' : '/tmp/mh-e2e-demo-report.md';
  const created = await request.post('/api/sandbox/escalations', {
    data: {
      sessionKey: 'e2e-real-session',
      deniedResource: { kind: 'path', value: targetPath, operation: 'write' },
      reason: '实机 E2E 精确写权限申请',
    },
  });
  expect(created.ok()).toBeTruthy();

  await card.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(card.getByText(targetPath)).toBeVisible();

  // 原生 L2 仅在 Windows 切换；其它平台切 L0 验证接口链路，最后统一恢复 L1
  if (isWin) {
    await card.getByRole('button', { name: 'L2', exact: true }).click();
    await expect.poll(async () => (await (await request.get('/api/sandbox/status')).json()).settings?.defaultLevel).toBe('L2');
  } else {
    await card.getByRole('button', { name: 'L0', exact: true }).click();
    await expect.poll(async () => (await (await request.get('/api/sandbox/status')).json()).settings?.defaultLevel).toBe('L0');
  }
  await card.getByRole('button', { name: 'L1', exact: true }).click();
  await expect.poll(async () => (await (await request.get('/api/sandbox/status')).json()).settings?.defaultLevel).toBe('L1');

  // 验证外部命令与后台沙箱开关真实读写落盘闭环，结束后恢复原状态
  const procSwitch = card.getByRole('switch', { name: '一次性外部命令启用沙箱' });
  const bgSwitch = card.getByRole('switch', { name: '后台运行命令启用沙箱' });
  await expect(procSwitch).toBeVisible();
  await bgSwitch.click();
  await expect.poll(async () => (await (await request.get('/api/sandbox/status')).json()).settings?.backgroundSandboxEnabled).toBe(true);
  await bgSwitch.click();
  await expect.poll(async () => (await (await request.get('/api/sandbox/status')).json()).settings?.backgroundSandboxEnabled).toBe(false);
  await procSwitch.click();
  await expect.poll(async () => (await (await request.get('/api/sandbox/status')).json()).settings?.processSandboxEnabled).toBe(false);
  await procSwitch.click();
  await expect.poll(async () => (await (await request.get('/api/sandbox/status')).json()).settings?.processSandboxEnabled).toBe(true);

  // 真实批准该精确资源
  await card.getByRole('button', { name: '批准仅此资源' }).click();
  await expect(card.getByText('暂无待审批申请')).toBeVisible();

  // 重新提交一条待审批申请供高清截图展示完整交互区
  await request.post('/api/sandbox/escalations', {
    data: {
      sessionKey: 'e2e-real-session',
      deniedResource: { kind: 'path', value: targetPath, operation: 'write' },
      reason: 'L2 沙箱拦截越界写入（演示）',
    },
  });
  await card.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(card.getByText(targetPath)).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  if (process.env.MH_SCREENSHOT_DIR || isWin) {
    const outDir = process.env.MH_SCREENSHOT_DIR || 'D:\\Temp\\mh-wave61-screenshots';
    mkdirSync(outDir, { recursive: true });
    await card.screenshot({ path: join(outDir, 'execution-sandbox-card.png') });
    await page.screenshot({ path: join(outDir, 'execution-sandbox-view.png') });
  }
});
