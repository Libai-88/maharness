import { expect, test } from '@playwright/test';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import type { ViewPayload } from '../src/generated/ui';
import { chatPlaceholder, frames, mockTaskEvents, sendTask, setupTaskPage } from './run-fixture';

const preview = 'maharness 文件审阅回放测试';
const answer = '文件检查完成。';
const model = 'file-review-fixture';

type ModelRequest = {
  messages?: { role: string; tool_call_id?: string }[];
  tools?: { function: { name: string; parameters?: { properties?: { nonce?: { enum?: string[] } } } } }[];
};

async function startReviewProvider(finish: Promise<void>, reviewPath: string) {
  const server = createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const chunk of req.setEncoding('utf8')) raw += chunk;
      const body = JSON.parse(raw) as ModelRequest;
      const probe = body.tools?.find((tool) => tool.function.name === 'confirm_tool_support');
      const nonce = probe?.function.parameters?.properties?.nonce?.enum?.[0];
      if (nonce) {
        const call = { id: 'probe', type: 'function', function: { name: 'confirm_tool_support', arguments: JSON.stringify({ nonce }) } };
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ model, choices: [{ message: { role: 'assistant', content: null, tool_calls: [call] } }] }));
        return;
      }

      const readCompleted = body.messages?.some((message) => message.role === 'tool' && message.tool_call_id === 'review-read');
      if (!readCompleted && !body.tools?.some((tool) => tool.function.name === 'read_file')) {
        res.writeHead(400).end('read_file missing from tool surface');
        return;
      }
      const call = {
        index: 0,
        id: 'review-read',
        type: 'function',
        function: { name: 'read_file', arguments: JSON.stringify({ path: reviewPath, review: true }) },
      };
      if (readCompleted) await finish;
      const choice = readCompleted
        ? { delta: { content: answer }, finish_reason: 'stop' }
        : { delta: { tool_calls: [call] }, finish_reason: 'tool_calls' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        `data: ${JSON.stringify({ model, choices: [choice], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`,
      );
    } catch {
      res.writeHead(400).end('invalid model fixture request');
    }
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return { server, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

for (const action of ['pause', 'cancel'] as const) {
  test(`文件审阅卡片在活动中和 ${action} 后均可刷新回放`, async ({ page, request }) => {
    const originalWorkspaces = await request.get('/api/workspaces');
    await expect(originalWorkspaces).toBeOK();
    const original = ((await originalWorkspaces.json()) as { path: string; current: boolean }[]).find((entry) => entry.current);
    if (!original) throw new Error('E2E server has no active workspace');
    const workspace = await mkdtemp(join(original.path, '.maharness-review-'));
    const reviewPath = `${basename(workspace)}/review.md`;
    let releaseAnswer!: () => void;
    const finish = new Promise<void>((resolve) => {
      releaseAnswer = resolve;
    });
    const { server, baseUrl } = await startReviewProvider(finish, reviewPath);
    let providerId: string | undefined;
    let sessionId: string | undefined;
    let runId: string | undefined;

    try {
      await writeFile(join(workspace, 'review.md'), preview);
      const provider = await request.post('/api/providers', {
        data: { label: model, baseUrl, apiKey: 'fixture-key', model, protocol: 'openai' },
      });
      await expect(provider).toBeOK();
      providerId = (await provider.json()).id;
      expect(await (await request.get('/api/providers')).json()).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: providerId, enabled: true, model })]),
      );
      expect(await (await request.get('/api/models')).json()).toEqual(
        expect.arrayContaining([expect.objectContaining({ provider: providerId, model })]),
      );
      const check = await request.post(`/api/providers/${providerId}/tool-check`, { data: { model } });
      await expect(check).toBeOK();
      expect(await check.json()).toMatchObject({ status: 'confirmed' });
      const session = await request.post('/api/sessions', { data: { model, provider: providerId } });
      await expect(session).toBeOK();
      sessionId = (await session.json()).id;
      const title = `文件审阅 E2E ${action}`;
      await expect(await request.patch(`/api/sessions/${sessionId}`, { data: { title } })).toBeOK();

      await page.goto('/');
      await page.getByTitle(title, { exact: true }).click();
      const input = page.getByPlaceholder(chatPlaceholder);
      await input.fill(`审阅 ${reviewPath}`);
      const send = page.getByTestId('send-btn');
      await expect(send).toBeEnabled();
      const runResponsePromise = page.waitForResponse(
        (entry) => entry.url().includes('/api/v2/sessions/') && entry.url().endsWith('/runs'),
      );
      const requestPromise = page.waitForRequest((entry) => entry.url().includes('/api/v2/sessions/') && entry.url().endsWith('/runs'));
      await send.click();
      const runRequest = await requestPromise;
      expect(runRequest.postDataJSON()).toMatchObject({ message: `审阅 ${reviewPath}`, model, provider: providerId });
      const runResponse = await runResponsePromise;
      const created = await runResponse.json();
      expect(created).toMatchObject({ run: { providerId } });
      runId = created.run.id;
      await expect(page.getByText(preview, { exact: true })).toBeVisible();
      await expect(page.getByText('第 1–1 行，共 1 行')).toBeVisible();
      await expect(page.getByText(answer)).toHaveCount(0);

      await page.reload();
      await expect(page.getByText(preview, { exact: true })).toHaveCount(1);
      await expect(page.getByTestId('tool-step')).toHaveCount(1);
      const runUrl = `/api/v2/runs/${runId}`;
      if (action === 'pause') {
        await page.getByTestId('stop-run-btn').click();
        await page.getByTestId('stop-run-menu').getByRole('button', { name: '暂停任务', exact: true }).click();
      } else {
        await page.getByTestId('stop-run-btn').click();
        await page.getByTestId('stop-run-menu').getByRole('button', { name: '取消任务', exact: true }).click();
      }
      await expect
        .poll(async () => (await (await request.get(runUrl)).json()).status)
        .toBe(action === 'pause' ? 'interrupted' : 'cancelled');
      await page.reload();
      await expect(page.getByText(preview, { exact: true })).toHaveCount(1);

      if (action === 'pause') {
        const resumed = page.waitForResponse((entry) => entry.url().endsWith(`${runUrl}/resume`));
        await page.getByRole('button', { name: '继续任务', exact: true }).click();
        expect((await resumed).status()).toBe(202);
        await expect(page.getByText(preview, { exact: true })).toHaveCount(1);
        releaseAnswer();
        await expect(page.getByText(answer, { exact: true })).toBeVisible();
        await expect.poll(async () => (await (await request.get(runUrl)).json()).status).toBe('completed');
        await page.reload();
        await expect(page.getByText(answer, { exact: true })).toBeVisible();
        await expect(page.getByText(preview, { exact: true })).toHaveCount(1);
      }
      const messagesUrl = `/api/sessions/${sessionId}/messages`;
      await expect
        .poll(async () => {
          const response = await request.get(messagesUrl);
          if (!response.ok()) return [];
          const messages = (await response.json()) as { view?: ViewPayload }[];
          return messages.flatMap((message) => message.view ?? []);
        })
        .toEqual([
          expect.objectContaining({
            meta: expect.objectContaining({ generatedBy: 'tool', sourceName: 'read_file' }),
            spec: expect.objectContaining({
              elements: expect.objectContaining({
                preview: { type: 'Text', props: { content: preview, variant: 'mono' } },
              }),
            }),
          }),
        ]);
    } finally {
      if (runId) await request.post(`/api/v2/runs/${runId}/cancel`);
      releaseAnswer();
      server.close();
      server.closeAllConnections();
      if (sessionId) await request.delete(`/api/sessions/${sessionId}`);
      if (providerId) {
        const providers = (await (await request.get('/api/providers')).json()) as { id: string; updatedAt: number }[];
        const provider = providers.find((entry) => entry.id === providerId);
        if (provider) await request.delete(`/api/providers/${providerId}`, { data: { expectedUpdatedAt: provider.updatedAt } });
      }
      await rm(join(workspace, 'review.md'), { force: true });
      await rmdir(workspace);
    }
  });
}

const reviewView: ViewPayload = {
  v: 1,
  spec: {
    root: 'root',
    elements: {
      root: { type: 'Card', props: { title: 'review.md' }, children: ['preview'] },
      preview: { type: 'Text', props: { content: '文件预览内容', variant: 'mono' } },
    },
  },
  meta: { generatedBy: 'tool', createdAt: 1765296000000, sourceName: 'read_file' },
};

test('工具视图经 SSE 显示并在会话刷新后回放', async ({ page }) => {
  await setupTaskPage(page);
  let savedMessages: unknown[] = [];
  await page.route('**/api/sessions/task-session/messages*', (route) => route.fulfill({ json: savedMessages }));
  await mockTaskEvents(page, (route) =>
    route.fulfill({
      body: frames([
        ['start', { traceId: 'genui-review' }],
        ['tool_start', { id: 'read-1', name: 'read_file', args: { path: 'review.md', review: true } }],
        ['tool_result', { id: 'read-1', name: 'read_file', summary: '已读取 review.md', ok: true, view: reviewView }],
        ['delta', { text: '文件检查完成。' }],
        ['done', { content: '文件检查完成。', usage: { input: 12, output: 4 }, cost: 0 }],
      ]),
    }),
  );

  await sendTask(page, '审阅 review.md');
  await expect(page.locator('[data-slot="card-title"]', { hasText: 'review.md' })).toBeVisible();
  await expect(page.getByText('文件预览内容')).toBeVisible();
  savedMessages = [
    {
      id: 'saved-review',
      sessionId: 'task-session',
      role: 'assistant',
      content: '文件检查完成。',
      view: reviewView,
      createdAt: Date.now(),
    },
  ];

  await page.reload();
  await expect(page.getByPlaceholder(chatPlaceholder)).toBeEnabled();
  await expect(page.getByText('文件检查完成。')).toBeVisible();
  await expect(page.getByText('文件预览内容')).toBeVisible();
});

test('视图 prompt 动作只填入输入框，不会自动创建任务', async ({ page }) => {
  const fixture = await setupTaskPage(page);
  const promptView: ViewPayload = {
    v: 1,
    spec: {
      root: 'root',
      elements: {
        root: { type: 'Card', props: { title: '继续检查' }, children: ['continue'] },
        continue: { type: 'Button', props: { label: '继续检查', action: 'continue' } },
      },
    },
    actions: [{ id: 'continue', kind: 'prompt', label: '继续检查', text: '检查剩余文件。' }],
    meta: { generatedBy: 'tool', createdAt: Date.now(), sourceName: 'read_file' },
  };

  await mockTaskEvents(page, (route) =>
    route.fulfill({
      body: frames([
        ['start', { traceId: 'genui-prompt' }],
        ['tool_result', { id: 'read-prompt', name: 'read_file', summary: '已读取文件', ok: true, view: promptView }],
        ['done', { content: '检查完成。', usage: { input: 12, output: 4 }, cost: 0 }],
      ]),
    }),
  );

  await sendTask(page, '检查文件');
  await expect(page.getByRole('button', { name: '继续检查' })).toBeVisible();
  const createCount = fixture.creates;
  await page.getByPlaceholder(chatPlaceholder).fill('已有草稿');
  await page.getByRole('button', { name: '继续检查' }).click();
  await expect(page.getByPlaceholder(chatPlaceholder)).toHaveValue('已有草稿\n\n检查剩余文件。');
  expect(fixture.creates).toBe(createCount);
  await page.getByTestId('send-btn').click();
  await expect.poll(() => fixture.creates).toBe(createCount + 1);
});
