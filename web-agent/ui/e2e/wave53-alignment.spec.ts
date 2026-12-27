import { expect, test, type Page } from '@playwright/test';

const now = Date.now();
const sha = 'a'.repeat(40);

interface Recorded {
  path: string;
  body: Record<string, unknown>;
}

function chatSession(id: string, title: string, parentSessionId?: string) {
  return {
    id,
    title,
    mode: 'normal',
    provider: 'design',
    model: 'design-model',
    pinned: 0,
    archived: 0,
    updatedAt: now,
    createdAt: now,
    ...(parentSessionId ? { parentSessionId, branchRootId: 'e2e-chat' } : {}),
  };
}

function codingSession(id: string, branch: string) {
  return {
    id,
    tenantId: 'default',
    workspaceId: 'ws1',
    workspacePath: 'D:/repo',
    title: id === 'cs_a' ? '修复登录' : '重构鉴权',
    branch,
    worktreePath: `D:/data/coding/${id}/worktree`,
    baseBranch: 'main',
    baseSha: sha,
    headSha: sha,
    status: 'active',
    chatSessionId: 'e2e-chat',
    createdAt: now,
    updatedAt: now,
  };
}

async function setup(page: Page) {
  const requests: Recorded[] = [];
  const chatA = chatSession('e2e-chat', '原始会话');
  const chatB = chatSession('e2e-fork', '分支会话', 'e2e-chat');
  const csA = codingSession('cs_a', 'feat/login');
  const csB = codingSession('cs_b', 'refactor/auth');

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const path = u.pathname;
    const method = req.method();
    const body = method === 'GET' ? {} : ((req.postDataJSON() ?? {}) as Record<string, unknown>);
    requests.push({ path, body });

    if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: '' });
    if (path === '/api/sessions' && method === 'GET') return route.fulfill({ json: [chatA, chatB] });
    const sessionDetail = /^\/api\/sessions\/([^/]+)$/.exec(path);
    if (sessionDetail && method === 'GET') {
      return route.fulfill({ json: sessionDetail[1] === 'e2e-fork' ? chatB : chatA });
    }
    const messages = /^\/api\/sessions\/([^/]+)\/messages$/.exec(path);
    if (messages && method === 'GET') {
      const list = [
        { id: 'm-u1', role: 'user', content: '第一版问题', ts: now - 5000 },
        { id: 'm-a1', role: 'assistant', content: '第一版回答', ts: now - 4000 },
      ];
      return route.fulfill({ json: list });
    }
    const lineage = /^\/api\/sessions\/([^/]+)\/lineage$/.exec(path);
    if (lineage && method === 'GET') {
      const currentId = lineage[1];
      return route.fulfill({
        json: {
          rootId: 'e2e-chat',
          currentId,
          tree: {
            id: 'e2e-chat',
            title: '原始会话',
            messageCount: 2,
            updatedAt: now,
            archived: 0,
            isCurrent: currentId === 'e2e-chat',
            children: [
              {
                id: 'e2e-fork',
                title: '分支会话',
                parentSessionId: 'e2e-chat',
                forkIndex: 1,
                messageCount: 2,
                updatedAt: now + 1,
                archived: 0,
                isCurrent: currentId === 'e2e-fork',
                children: [],
              },
            ],
          },
          versions: [
            {
              userIndex: 0,
              currentMessageId: 'm-u1',
              options: [
                {
                  sessionId: 'e2e-chat',
                  messageId: 'm-u1',
                  title: '第一版问题',
                  preview: '第一版问题',
                  isCurrent: currentId === 'e2e-chat',
                },
                {
                  sessionId: 'e2e-fork',
                  messageId: 'm-u1-b',
                  title: '第二版问题',
                  preview: '第二版问题',
                  isCurrent: currentId === 'e2e-fork',
                },
              ],
            },
          ],
        },
      });
    }
    const exportMatch = /^\/api\/sessions\/([^/]+)\/export$/.exec(path);
    if (exportMatch && method === 'GET') {
      const format = u.searchParams.get('format');
      if (format === 'zip') {
        return route.fulfill({
          status: 200,
          contentType: 'application/zip',
          headers: { 'content-disposition': `attachment; filename="session-${exportMatch[1]}.zip"` },
          body: Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'text/markdown; charset=utf-8',
        headers: { 'content-disposition': `attachment; filename="session-${exportMatch[1]}.md"` },
        body: '# 原始会话\n',
      });
    }

    if (path === '/api/coding/sessions' && method === 'GET') {
      return route.fulfill({ json: { sessions: [csA, csB] } });
    }
    const codingDetail = /^\/api\/coding\/sessions\/([^/]+)$/.exec(path);
    if (codingDetail && method === 'GET') {
      return route.fulfill({ json: { session: codingDetail[1] === 'cs_b' ? csB : csA, rounds: [] } });
    }
    const conflictsGet = /^\/api\/coding\/sessions\/([^/]+)\/conflicts$/.exec(path);
    if (conflictsGet && method === 'GET') {
      return route.fulfill({
        json: {
          session: csA,
          merging: true,
          conflicts: [
            {
              path: 'src/app.ts',
              binary: false,
              segments: [
                { type: 'text', text: 'const x = 1;\n' },
                { type: 'conflict', ours: 'const a = "ours";', theirs: 'const a = "theirs";' },
              ],
            },
          ],
        },
      });
    }
    if (/\/api\/coding\/sessions\/[^/]+\/conflicts\/resolve$/.test(path) && method === 'POST') {
      return route.fulfill({ json: { session: csA, finished: true, remaining: [] } });
    }
    if (/\/api\/coding\/sessions\/[^/]+\/pr-status$/.test(path) && method === 'POST') {
      return route.fulfill({
        json: {
          syncedAt: now,
          pr: {
            found: true,
            number: 42,
            title: 'Fix login flow',
            state: 'open',
            url: 'https://github.com/o/r/pull/42',
            mergeableState: 'clean',
          },
        },
      });
    }
    if (path === '/api/coding/sessions/batch' && method === 'POST') {
      const ids = (body.ids as string[]) ?? [];
      return route.fulfill({
        json: { results: ids.map((id) => ({ id, ok: true, cardId: `card_${id}` })), succeeded: ids.length, failed: 0 },
      });
    }
    if (path === '/api/cards' && method === 'GET') return route.fulfill({ json: { cards: [] } });
    if (
      path === '/api/v2/runs' ||
      path === '/api/plugins' ||
      path === '/api/plugins/diagnostics' ||
      path === '/api/models' ||
      path === '/api/providers'
    ) {
      return route.fulfill({ json: [] });
    }
    if (path === '/api/workspaces') return route.fulfill({ json: [{ id: 'ws1', path: 'D:/repo', name: '示例仓库', current: true }] });
    if (path === '/api/nav') return route.fulfill({ json: { items: [] } });
    if (path === '/api/commands/list') return route.fulfill({ json: { commands: [] } });
    if (path === '/api/materials/capabilities') return route.fulfill({ json: { capabilities: [] } });
    if (path === '/api/config') {
      return route.fulfill({
        json: {
          revision: 'config-1',
          context: { maxTokens: 60000 },
          cache: { l1Threshold: 0.58, l2TtlMin: 30 },
          agent: { fallbackProviders: [], maxTurns: 30 },
          provider: {},
          taskTypes: ['默认'],
          routingTargets: [],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  return { requests };
}

test('分支谱系树弹窗、消息版本 < 1/n > 切换与含图 ZIP / PNG 分享图导出', async ({ page }) => {
  await setup(page);
  await expect(page.getByTestId('branch-version-nav')).toContainText('1/2');
  await page.getByTestId('branch-version-next').click();
  await expect(page.locator('.chat-session-title')).toContainText('分支会话');

  await expect(page.getByTestId('session-actions-menu')).toBeEnabled();
  await page.getByTestId('session-actions-menu').click();
  await page.getByTestId('session-lineage-action').click();
  await expect(page.getByTestId('session-lineage-dialog')).toBeVisible();
  await expect(page.getByTestId('session-lineage-dialog')).toContainText('原始会话');
  await expect(page.getByTestId('session-lineage-dialog')).toContainText('当前分支');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('session-lineage-dialog')).toBeHidden();

  await page.getByTestId('session-actions-menu').click();
  const zipItem = page.getByTestId('export-zip-action');
  await expect(zipItem).toBeEnabled();
  const [zipDl] = await Promise.all([page.waitForEvent('download'), zipItem.click()]);
  expect(zipDl.suggestedFilename()).toMatch(/\.zip$/);
  await expect(zipItem).toBeHidden();

  await page.getByTestId('session-actions-menu').click();
  const pngItem = page.getByTestId('export-png-action');
  await expect(pngItem).toBeEnabled();
  const [pngDl] = await Promise.all([page.waitForEvent('download'), pngItem.click()]);
  expect(pngDl.suggestedFilename()).toMatch(/-page1\.png$/);
});

test('CodingSession 批量多选合并审批与复述确认批量清理', async ({ page }) => {
  const { requests } = await setup(page);
  await page.locator('.ms-nav-item').filter({ hasText: '编码会话' }).click();
  await expect(page.getByTestId('coding-sessions-panel')).toBeVisible();

  await page.getByTestId('coding-batch-check-cs_a').check();
  await page.getByTestId('coding-batch-check-cs_b').check();
  await expect(page.getByTestId('coding-batch-bar')).toContainText('已选 2 项');
  await page.getByTestId('batch-merge-btn').click();
  await expect
    .poll(() => requests.find((r) => r.path === '/api/coding/sessions/batch')?.body)
    .toEqual({
      action: 'merge',
      ids: ['cs_a', 'cs_b'],
    });
  await expect(page.getByTestId('coding-batch-bar')).toBeHidden();

  await page.getByTestId('coding-batch-check-cs_b').check();
  await page.getByTestId('batch-cleanup-btn').click();
  await expect(page.getByTestId('batch-cleanup-confirm')).toBeVisible();
  await expect(page.getByTestId('batch-cleanup-submit')).toBeDisabled();
  await page.getByTestId('batch-cleanup-ack').check();
  await page.getByTestId('batch-cleanup-submit').click();
  await expect
    .poll(() => requests.filter((r) => r.path === '/api/coding/sessions/batch').map((r) => r.body.action))
    .toEqual(['merge', 'cleanup']);
});

test('CodingSession PR 状态同步与冲突块三选一提交', async ({ page }) => {
  const { requests } = await setup(page);
  await page.locator('.ms-nav-item').filter({ hasText: '编码会话' }).click();
  await expect(page.getByTestId('coding-pr-status-panel')).toBeVisible();
  await page.getByTestId('pr-status-sync-btn').click();
  await expect(page.getByTestId('pr-status-badge')).toContainText('PR #42');

  await page.getByTestId('open-conflict-resolver-btn').click();
  await expect(page.getByTestId('coding-conflict-dialog')).toBeVisible();
  await page.getByTestId('conflict-choice-src/app.ts-0-theirs').click();
  await page.getByTestId('conflict-submit-btn').click();
  await expect
    .poll(() => requests.find((r) => r.path.endsWith('/conflicts/resolve'))?.body)
    .toMatchObject({ resolutions: [{ path: 'src/app.ts', blockChoices: ['theirs'] }], finish: true });
});
