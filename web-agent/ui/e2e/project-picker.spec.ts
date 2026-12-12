import { expect, test } from '@playwright/test';
import { setupTaskPage } from './run-fixture';

const project = (id: string, name: string, path: string, current = false) => ({ id, name, path, current });

test('项目列表按 workspaceId 过滤：路径不同的团队租户也能归属同一项目', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/workspaces', (route) =>
    route.fulfill({
      json: [project('p1', '项目一', 'D:/demo/one', true), project('p2', '项目二', 'D:/demo/two')],
    }),
  );
  await page.route('**/api/sessions*', (route) =>
    route.fulfill({
      json: [
        {
          id: 's1',
          title: '项目一对话',
          model: 'e2e-model',
          provider: 'e2e-provider',
          workspaceId: 'p1',
          workspace: 'D:/demo/one/.tenants/team-a',
          createdAt: 1,
          updatedAt: 2,
        },
        {
          id: 's2',
          title: '项目二对话',
          model: 'e2e-model',
          provider: 'e2e-provider',
          workspaceId: 'p2',
          workspace: 'D:/demo/two',
          createdAt: 2,
          updatedAt: 1,
        },
      ],
    }),
  );
  await page.reload();
  await expect(page.getByTitle('项目一对话')).toBeVisible();
  await expect(page.getByTitle('项目二对话')).toHaveCount(0);

  await page.getByLabel('会话工作区').click();
  await page.getByRole('option', { name: '项目二' }).click();
  await expect(page.getByTitle('项目二对话')).toBeVisible();
  await expect(page.getByTitle('项目一对话')).toHaveCount(0);
});

test('新建项目：浏览文件夹选中目录后提交名称与绝对路径', async ({ page }) => {
  await setupTaskPage(page);
  await page.route('**/api/workspaces/folders', (route) => {
    const body = route.request().postDataJSON() as { path?: string };
    return route.fulfill({
      json: {
        path: body.path ?? 'D:/demo',
        parent: 'D:/',
        folders: [{ name: 'new-app', path: 'D:/demo/new-app' }],
        selectable: true,
      },
    });
  });
  let created: { name?: string; path?: string } | undefined;
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: [] });
    created = route.request().postDataJSON() as { name?: string; path?: string };
    return route.fulfill({ json: project('new-project', created.name ?? '', created.path ?? '') });
  });

  await page.getByRole('button', { name: '新建工作区', exact: true }).click();
  await page.getByLabel('工作区名称').fill('新项目');
  await page.getByRole('button', { name: '浏览文件夹' }).click();
  await expect(page.getByRole('heading', { name: '选择文件夹' })).toBeVisible();
  await page.getByRole('button', { name: 'new-app' }).click();
  await page.getByRole('button', { name: '选择此文件夹' }).click();
  await expect(page.getByLabel('工作区文件夹')).toHaveValue('D:/demo/new-app');
  await page.getByRole('button', { name: '创建工作区' }).click();
  await expect.poll(() => created).toEqual({ name: '新项目', path: 'D:/demo/new-app' });
});
