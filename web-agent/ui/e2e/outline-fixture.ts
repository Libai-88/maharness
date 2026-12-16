import { expect, type Page } from '@playwright/test';
import type { Message, Session } from '../src/types';
import { installRunMocks } from './run-fixture';

export const outlineSession: Session = {
  id: 'outline-session',
  title: '长会话目录核对',
  model: 'demo',
  provider: 'demo',
  mode: 'normal',
  planPending: 0,
  archived: 0,
  pinned: 0,
  createdAt: 1,
  updatedAt: 1,
};

export function outlineHistory(count: number): Message[] {
  return Array.from({ length: count }, (_, index) => [
    {
      id: `u-${index}`,
      sessionId: outlineSession.id,
      role: 'user' as const,
      content: `第 ${index + 1} 轮目标，核对布局与目录`,
      createdAt: index * 10 + 1,
    },
    {
      id: `a-${index}`,
      sessionId: outlineSession.id,
      role: 'assistant' as const,
      content: `第 ${index + 1} 轮答复。\n\n${'这是用于撑开长会话高度的说明文字，包含中文与 English mixed content。\n\n'.repeat(6)}`,
      createdAt: index * 10 + 2,
    },
  ]).flat();
}

export async function setupOutlinePage(page: Page, turns = 14) {
  await installRunMocks(page);
  await page.route('**/api/sessions*', (route) => route.fulfill({ json: [outlineSession] }));
  await page.route('**/api/sessions/*/messages*', (route) => route.fulfill({ json: outlineHistory(turns) }));
  await page.route('**/api/sessions/*/checkpoint', (route) => route.fulfill({ json: { exists: false } }));
  await page.route('**/api/sessions/*/plan', (route) => route.fulfill({ json: { plan: null } }));
  await page.route('**/api/plugins/goal-plan/plan*', (route) => route.fulfill({ json: { plan: null } }));
  await page.route('**/api/approvals**', (route) =>
    route.fulfill({ json: route.request().method() === 'POST' ? { ok: true } : { pending: [] } }),
  );
  await page.route('**/api/providers', (route) =>
    route.fulfill({ json: [{ id: 'demo', label: '演示模型', model: 'demo', enabled: true, hasKey: true }] }),
  );
  await page.route('**/api/models', (route) =>
    route.fulfill({ json: [{ id: 'demo@demo', provider: 'demo', model: 'demo', label: '演示模型' }] }),
  );
  await page.route('**/api/events', (route) => route.fulfill({ contentType: 'text/event-stream', body: '' }));
  await page.route('**/api/trace/stats', (route) => route.fulfill({ json: { trace: {}, cache: {}, l1Enabled: false } }));
  await page.route('**/api/commands/list', (route) => route.fulfill({ json: { commands: [] } }));
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  await expect(page.getByTestId('msg-bubble-assistant').first()).toBeVisible();
  await expect(page.getByTestId('session-outline-trigger')).toBeVisible();
}
