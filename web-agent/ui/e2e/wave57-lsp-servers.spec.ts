import { expect, test, type Page } from '@playwright/test';

async function openAdvancedSettings(page: Page) {
  await page.goto('/');
  const settings = page.getByRole('button', { name: '设置', exact: true });
  if (!(await settings.isVisible().catch(() => false))) {
    const toggle = page.getByRole('button', { name: 'Toggle Sidebar' });
    if (await toggle.isVisible().catch(() => false)) await toggle.click();
  }
  await settings.click();
  await expect(page.getByRole('tab', { name: '通用', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '高级', exact: true }).click();
  await expect(page.getByTestId('lsp-servers-panel')).toBeVisible();
}

test('LSP 服务器配置面板：预设新增、持久化、本机命令探测握手诊断与删除', async ({ page }) => {
  test.setTimeout(90_000);
  await openAdvancedSettings(page);
  const panel = page.getByTestId('lsp-servers-panel');
  await expect(panel.getByTestId('lsp-empty')).toBeVisible();
  for (const label of ['TypeScript / JavaScript', 'Python (pyright)', 'Rust (rust-analyzer)', 'C / C++ (clangd)', 'Go (gopls)']) {
    await expect(panel.getByRole('button', { name: label })).toBeVisible();
  }

  await panel.getByTestId('lsp-preset-typescript').click();
  await expect(panel.getByTestId('lsp-field-name')).toHaveValue('typescript');
  await expect(panel.getByTestId('lsp-field-command')).toHaveValue('typescript-language-server');
  await expect(panel.getByTestId('lsp-field-args')).toHaveValue('--stdio');
  await panel.getByTestId('lsp-test-draft').click();
  await expect(panel.getByTestId('lsp-draft-result')).toContainText(/握手成功|握手失败/, { timeout: 30_000 });
  await panel.getByTestId('lsp-save').click();
  await expect(panel.getByTestId('lsp-row-typescript')).toBeVisible();
  await expect(panel.getByTestId('lsp-server-editor')).toHaveCount(0);

  await panel.getByTestId('lsp-add-server').click();
  await panel.getByTestId('lsp-field-name').fill('missing');
  await panel.getByTestId('lsp-field-command').fill('mh-lsp-command-that-does-not-exist');
  await panel.getByTestId('lsp-field-extensions').fill('.txt');
  await panel.getByTestId('lsp-save').click();
  await expect(panel.getByTestId('lsp-row-missing')).toBeVisible();
  await panel.getByTestId('lsp-test-missing').click();
  await expect(panel.getByTestId('lsp-result-missing')).toContainText('握手失败', { timeout: 30_000 });
  await expect(panel.getByTestId('lsp-result-missing')).toContainText('PATH 中未找到该命令');

  await page.reload();
  await openAdvancedSettings(page);
  await expect(page.getByTestId('lsp-row-typescript')).toBeVisible();
  await expect(page.getByTestId('lsp-row-missing')).toBeVisible();
  await page.getByTestId('lsp-test-typescript').click();
  await expect(page.getByTestId('lsp-result-typescript')).toContainText(/握手成功|握手失败/, { timeout: 30_000 });

  await page.getByTestId('lsp-delete-missing').click();
  await expect(page.getByRole('alertdialog')).toContainText('删除 language server「missing」？');
  await page.getByTestId('lsp-delete-confirm').click();
  await expect(page.getByTestId('lsp-row-missing')).toHaveCount(0);
  await page.getByTestId('lsp-delete-typescript').click();
  await page.getByTestId('lsp-delete-confirm').click();
  await expect(page.getByTestId('lsp-empty')).toBeVisible();
});
