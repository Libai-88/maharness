import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

interface RecordedRequest {
  path: string;
  method: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

interface MockState {
  chatCards: Record<string, unknown>[];
  codingCards: Record<string, unknown>[];
  sessions: Record<string, unknown>[];
  rounds: Record<string, unknown>[];
  messagesBySession: Record<string, Record<string, unknown>[]>;
  requests: RecordedRequest[];
  cardsById: Map<string, Record<string, unknown>>;
}

const now = Date.now();
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);

function baseCodingRound() {
  return {
    id: 'rd_1',
    codingSessionId: 'cs_1',
    tenantId: 'default',
    agent: 'host',
    objective: '实现登录重定向',
    status: 'completed',
    baseSha,
    headSha,
    commitSha: headSha,
    changeId: 'chg_1234567890abcdef',
    digest: 'd'.repeat(64),
    summary: '完成登录重定向',
    filesChanged: 1,
    createdAt: now,
    finishedAt: now + 1000,
  };
}

function baseCodingSession(title = '修复登录', id = 'cs_1') {
  return {
    id,
    tenantId: 'default',
    workspaceId: 'ws1',
    workspacePath: 'D:/repo',
    title,
    branch: `maharness/coding-${id}`,
    worktreePath: `D:/data/coding/${id}/worktree`,
    baseBranch: 'main',
    baseSha,
    headSha,
    status: 'active',
    chatSessionId: 'e2e-chat',
    createdAt: now,
    updatedAt: now,
  };
}

function baseCodingDiff(session: Record<string, unknown>) {
  return {
    baseSha: String(session.baseSha),
    headSha: String(session.headSha),
    branch: String(session.branch),
    digest: 'd'.repeat(64),
    changeId: 'chg_1234567890abcdef',
    text: 'diff --git a/src/login.ts b/src/login.ts\n+redirect to /home',
    files: [{ path: 'src/login.ts', additions: 3, deletions: 1, binary: false }],
    filesChanged: 1,
    dirtyFiles: 0,
    truncated: false,
  };
}

function makeState(): MockState {
  const questionCard = {
    id: 'card_q1',
    kind: 'question',
    status: 'pending',
    title: '选择登录重定向方案',
    body: '请选择一种登录后的跳转策略。',
    payload: {
      options: [
        { id: 'a', label: '方案 A', description: '渐进式迁移' },
        { id: 'b', label: '方案 B' },
      ],
      allowFreeText: true,
    },
    sessionId: 'e2e-chat',
    createdAt: now,
    expiresAt: now + 300_000,
    cardToken: 'tok_q1',
  };
  const secretCard = {
    id: 'card_s1',
    kind: 'secret',
    status: 'pending',
    title: '请填写 GitHub Token',
    body: '只保存到本机加密保管库。',
    payload: { secretRef: 'github.token' },
    sessionId: 'e2e-chat',
    createdAt: now,
    expiresAt: now + 300_000,
    cardToken: 'tok_s1',
  };
  const approvalCard = {
    id: 'card_a1',
    kind: 'approval',
    status: 'pending',
    title: '推送分支：maharness/coding-cs_1',
    body: '批准后将把当前提交推送到 origin。',
    payload: { action: 'push', headSha, digest: 'd'.repeat(64), branch: 'maharness/coding-cs_1' },
    codingSessionId: 'cs_1',
    createdAt: now,
    expiresAt: now + 300_000,
    cardToken: 'tok_a1',
  };
  const state: MockState = {
    chatCards: [questionCard, secretCard],
    codingCards: [approvalCard],
    sessions: [baseCodingSession(), { ...baseCodingSession('清理缓存', 'cs_2'), status: 'merged' }],
    rounds: [baseCodingRound()],
    messagesBySession: {},
    requests: [],
    cardsById: new Map([
      ['card_q1', questionCard],
      ['card_s1', secretCard],
      ['card_a1', approvalCard],
    ]),
  };
  return state;
}

function handleCodingApi(
  path: string,
  method: string,
  body: Record<string, unknown>,
  state: MockState,
  search: URLSearchParams,
): { handled: boolean; status?: number; data?: unknown } {
  if (path === '/api/workspaces' && method === 'GET')
    return { handled: true, data: [{ id: 'ws1', path: 'D:/repo', name: '示例仓库', current: true }] };
  if (path === '/api/local-engines' && method === 'GET') {
    return {
      handled: true,
      data: {
        revision: 'e1',
        engines: [
          {
            id: 'claude-code',
            displayName: 'Claude Code',
            enabled: true,
            allowWrite: true,
            command: 'claude',
            args: [],
            timeoutMs: 120000,
            maxConcurrency: 1,
            minIntervalMs: 0,
            rateLimitCooldownMs: 0,
            maxQueue: 4,
            sessionResume: false,
          },
        ],
        errors: [],
        enabled: 1,
        writable: 1,
      },
    };
  }
  if (path === '/api/coding/sessions' && method === 'GET') {
    const q = (search.get('q') ?? '').trim().toLowerCase();
    const status = search.get('status') ?? 'all';
    const sessions = state.sessions
      .filter((session) => session.status !== 'deleted')
      .filter((session) => status === 'all' || session.status === status)
      .filter((session) => {
        if (!q) return true;
        const haystack = [session.title, session.branch, session.id, session.workspacePath].map((value) => String(value).toLowerCase());
        return haystack.some((value) => value.includes(q));
      });
    return { handled: true, data: { sessions } };
  }
  if (path === '/api/coding/sessions' && method === 'POST') {
    const created = { ...baseCodingSession(String(body.title || 'E2E 新任务')), id: 'cs_2', branch: 'maharness/coding-cs_2' };
    state.sessions = [created, ...state.sessions];
    return { handled: true, data: { session: created } };
  }
  const detail = /^\/api\/coding\/sessions\/([^/]+)$/.exec(path);
  if (detail && method === 'DELETE') {
    const session = state.sessions.find((item) => item.id === detail[1]) ?? baseCodingSession();
    session.status = 'deleted';
    return { handled: true, data: { ok: true, session } };
  }
  if (detail && method === 'GET') {
    const session = state.sessions.find((item) => item.id === detail[1]) ?? baseCodingSession();
    const rounds = detail[1] === 'cs_1' ? state.rounds : [];
    return { handled: true, data: { session, rounds } };
  }
  const roundDiffMatch = /^\/api\/coding\/sessions\/([^/]+)\/rounds\/([^/]+)\/diff$/.exec(path);
  if (roundDiffMatch && method === 'GET') {
    const session = state.sessions.find((item) => item.id === roundDiffMatch[1]) ?? baseCodingSession();
    return { handled: true, data: { session, diff: baseCodingDiff(session) } };
  }
  const rollbackMatch = /^\/api\/coding\/sessions\/([^/]+)\/rounds\/([^/]+)\/rollback$/.exec(path);
  if (rollbackMatch && method === 'POST') {
    const round = state.rounds.find((item) => item.id === rollbackMatch[2]);
    if (!round) return { handled: true, status: 404, data: { error: '编码轮次不存在', code: 'CODING_ROUND_NOT_FOUND' } };
    if (body.confirm !== true) return { handled: true, status: 400, data: { error: '请确认回滚', code: 'CONFIRM_REQUIRED' } };
    round.status = 'rolled_back';
    return { handled: true, data: { round, rolledBack: [round.id] } };
  }
  const diffMatch = /^\/api\/coding\/sessions\/([^/]+)\/diff$/.exec(path);
  if (diffMatch && method === 'GET') {
    const session = state.sessions.find((item) => item.id === diffMatch[1]) ?? baseCodingSession();
    return { handled: true, data: { session, diff: baseCodingDiff(session) } };
  }
  const actionMatch = /^\/api\/coding\/sessions\/([^/]+)\/actions\/([^/]+)$/.exec(path);
  if (actionMatch && method === 'POST') {
    if (actionMatch[2] === 'merge' && body.baseBranch === 'conflict') {
      return {
        handled: true,
        status: 409,
        data: {
          error: '与基准分支 conflict 存在合并冲突：src/shared.ts',
          code: 'MERGE_CONFLICT',
          details: { baseBranch: 'conflict', conflicts: ['src/shared.ts'] },
        },
      };
    }
    const label = actionMatch[2] === 'merge' ? '合并回基准分支' : '创建 Pull Request';
    const card = {
      ...(state.codingCards[0] ?? {}),
      id: `card_${actionMatch[2]}_e2e`,
      title: `${label}：${String(actionMatch[2])}`,
      status: 'pending',
      payload: { action: actionMatch[2], headSha, digest: 'd'.repeat(64), branch: 'maharness/coding-cs_1' },
      cardToken: `tok_${actionMatch[2]}`,
    };
    state.codingCards = [card, ...state.codingCards];
    return { handled: true, data: { cardId: card.id, card } };
  }
  return { handled: false };
}

function handleCardsApi(
  fullUrl: string,
  method: string,
  body: Record<string, unknown>,
  state: MockState,
): { handled: boolean; data?: unknown } {
  const url = new URL(fullUrl);
  const path = url.pathname;
  if (path === '/api/cards' && method === 'GET') {
    const codingSessionId = url.searchParams.get('codingSessionId');
    return { handled: true, data: { cards: codingSessionId ? state.codingCards : state.chatCards } };
  }
  if (path === '/api/cards/secret-request' && method === 'POST') {
    const card = {
      id: 'card_secret_req',
      kind: 'secret',
      status: 'pending',
      title: String(body.title || '密钥'),
      payload: { secretRef: String(body.secretRef || '') },
      codingSessionId: body.codingSessionId,
      createdAt: now,
      expiresAt: now + 300_000,
    };
    state.codingCards = [card, ...state.codingCards];
    return { handled: true, data: { ok: true, card } };
  }
  const respondMatch = /^\/api\/cards\/([^/]+)\/respond$/.exec(path);
  if (respondMatch && method === 'POST') {
    const id = respondMatch[1];
    state.chatCards = state.chatCards.filter((card) => card.id !== id);
    state.codingCards = state.codingCards.filter((card) => card.id !== id);
    return { handled: true, data: { ok: true } };
  }
  return { handled: false };
}

function handleAppApi(path: string, method: string, body: Record<string, unknown>, state: MockState): { handled: boolean; data?: unknown } {
  if (path === '/api/commands/list')
    return { handled: true, data: { commands: [{ name: 'help', usage: '', description: '列出帮助', source: 'builtin' }] } };
  if (path === '/api/sessions' && method === 'GET') {
    return {
      handled: true,
      data: [
        {
          id: 'e2e-chat',
          title: '卡片验证会话',
          mode: 'normal',
          provider: 'design',
          model: 'design-model',
          pinned: 0,
          archived: 0,
          updatedAt: now,
          createdAt: now,
        },
      ],
    };
  }
  const forkMatch = /^\/api\/sessions\/([^/]+)\/fork$/.exec(path);
  if (forkMatch && method === 'POST') {
    const source = state.messagesBySession[forkMatch[1]] ?? [];
    const messageId = typeof body.messageId === 'string' ? body.messageId : '';
    const boundary = body.boundary === 'before' ? 'before' : 'through';
    let copied = source;
    if (messageId) {
      const index = source.findIndex((message) => message.id === messageId);
      if (index >= 0) copied = source.slice(0, boundary === 'before' ? index : index + 1);
    }
    const isMessageFork = !!messageId;
    const forkId = boundary === 'before' ? 'e2e-edit-fork' : isMessageFork ? 'e2e-branch-fork' : 'e2e-fork';
    state.messagesBySession[forkId] = copied;
    return {
      handled: true,
      data: {
        session: {
          id: forkId,
          title: boundary === 'before' ? '卡片验证会话 · 编辑分支' : '卡片验证会话 · 分支',
          mode: 'normal',
          provider: 'design',
          model: 'design-model',
          pinned: 0,
          archived: 0,
          updatedAt: now,
          createdAt: now,
        },
        messageCount: copied.length,
      },
    };
  }
  const messagesMatch = /^\/api\/sessions\/([^/]+)\/messages$/.exec(path);
  if (messagesMatch && method === 'GET') return { handled: true, data: state.messagesBySession[messagesMatch[1]] ?? [] };
  const runCreateMatch = /^\/api\/v2\/sessions\/([^/]+)\/runs$/.exec(path);
  if (runCreateMatch && method === 'POST') {
    return {
      handled: true,
      data: {
        runId: 'run-branch-e2e',
        run: {
          id: 'run-branch-e2e',
          sessionId: runCreateMatch[1],
          status: 'running',
          eventCursor: 0,
          createdAt: now,
          updatedAt: now,
        },
      },
    };
  }
  if (path === '/api/v2/runs/run-branch-e2e' && method === 'GET') {
    return {
      handled: true,
      data: {
        id: 'run-branch-e2e',
        sessionId: 'e2e-edit-fork',
        status: 'completed',
        eventCursor: 2,
        answer: '已收到修改后的问题',
        tokensIn: 1,
        tokensOut: 2,
        cost: 0,
        createdAt: now,
        updatedAt: now,
      },
    };
  }
  if (/\/checkpoint$/.test(path)) return { handled: true, data: { exists: false } };
  if (path === '/api/models')
    return {
      handled: true,
      data: [
        { id: 'design@design-model', provider: 'design', model: 'design-model', label: '设计模型', reasoning: true, contextWindow: 128000 },
      ],
    };
  if (path === '/api/providers') {
    return {
      handled: true,
      data: [
        {
          id: 'design',
          label: '设计模型',
          baseUrl: 'https://example.test/v1',
          model: 'design-model',
          protocol: 'openai',
          priceIn: 0,
          priceOut: 0,
          enabled: true,
          hasKey: true,
          apiKeyMasked: 'sk-***',
          toolCheck: { status: 'unknown' },
          createdAt: 1,
          updatedAt: 8,
        },
      ],
    };
  }
  if (path === '/api/providers/models')
    return {
      handled: true,
      data: {
        models: [{ id: 'design-model', vision: true, tools: true, reasoning: false, contextWindow: 128000, priceIn: 0, priceOut: 0 }],
      },
    };
  if (path === '/api/items') return { handled: true, data: { items: [], projects: [] } };
  if (path === '/api/automations') return { handled: true, data: { automations: [], occurrences: [] } };
  if (path === '/api/v2/runs') return { handled: true, data: [] };
  if (path === '/api/plugins') return { handled: true, data: [] };
  if (path === '/api/plugins/diagnostics') return { handled: true, data: [] };
  if (path === '/api/nav') return { handled: true, data: { items: [] } };
  if (path === '/api/trace/stats') return { handled: true, data: { trace: {}, cache: {}, l1Enabled: true } };
  if (path === '/api/personas') return { handled: true, data: [] };
  if (path === '/api/skills') return { handled: true, data: { installed: [], market: [] } };
  if (path === '/api/skills/lock') return { handled: true, data: { skills: [] } };
  if (path === '/api/rules')
    return {
      handled: true,
      data: { globalFiles: [], projectFiles: [], policy: [], errors: [], promptChars: 0, policyRevisions: {}, ruleFileRevisions: {} },
    };
  if (path === '/api/git/status') return { handled: true, data: { repo: true, branch: 'main', ahead: 0, staged: [], changes: [] } };
  if (path === '/api/security')
    return {
      handled: true,
      data: {
        bind: '127.0.0.1:3000',
        mutationAuthRequired: true,
        mutationTokenHeader: 'x-maharness-token',
        approvalTokenRequired: true,
        masterKey: { state: 'ready', available: true },
        credentials: { broken: [] },
        policy: {},
      },
    };
  if (path === '/api/workbench/summary') {
    return {
      handled: true,
      data: {
        schemaVersion: 1,
        today: new Date().toISOString().slice(0, 10),
        todayItems: [],
        overdue: [],
        upcoming: [],
        unscheduled: [],
        pendingAutomations: [],
        automations: [],
        recentRuns: [],
        artifacts: [],
        projects: [],
        notes: [],
        cards: {
          pending: 1,
          expired: 1,
          unanswered: 2,
          items: [
            {
              id: 'card_q1',
              kind: 'question',
              status: 'pending',
              title: '选择登录重定向方案',
              sessionId: 'e2e-chat',
              createdAt: now,
              expiresAt: now + 300_000,
            },
            {
              id: 'card_e1',
              kind: 'approval',
              status: 'expired',
              title: '创建 Pull Request：pr',
              codingSessionId: 'cs_1',
              createdAt: now,
              expiresAt: now - 1000,
            },
          ],
        },
        metrics: {
          schemaVersion: 1,
          firstTaskSuccessRate: null,
          takeoverRate: null,
          recoveredAfterFailureRate: null,
          automaticRecoveryRate: null,
          invalidToolCalls: 0,
          duplicateToolCalls: 0,
          capabilitySelectionFailures: 0,
          durationMs: 0,
          modelCalls: 0,
          costUsd: 0,
          experienceReviewCostUsd: 0,
          experienceReviewCount: 0,
        },
        experience: {
          schemaVersion: 1,
          reviewCount: 0,
          negativeReviews: 0,
          averageScore: null,
          undecidedFindings: 0,
          openFindings: 0,
          findings: [],
          recentReviews: [],
        },
      },
    };
  }
  if (path === '/api/config')
    return {
      handled: true,
      data: {
        revision: 'config-1',
        context: { maxTokens: 60000 },
        cache: { l1Threshold: 0.58, l2TtlMin: 30 },
        agent: { fallbackProviders: [], maxTurns: 30 },
        provider: {},
        taskTypes: ['默认'],
        routingTargets: [],
      },
    };
  if (path === '/api/stats') return { handled: true, data: state };
  return { handled: false };
}

async function setup(page: Page, initialMessages: Record<string, unknown>[] = []) {
  const state = makeState();
  state.messagesBySession['e2e-chat'] = initialMessages;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = request.url();
    const path = new URL(url).pathname;
    const method = request.method();
    const body = method === 'GET' ? {} : ((request.postDataJSON() ?? {}) as Record<string, unknown>);
    if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: '' });
    if (/^\/api\/v2\/runs\/run-branch-e2e\/events$/.test(path) && method === 'GET') {
      const sse = [
        'id: 1',
        'event: delta',
        'data: {"text":"已收到修改后的问题"}',
        '',
        'id: 2',
        'event: done',
        'data: {"content":"已收到修改后的问题","usage":{"input":1,"output":2},"cost":0}',
        '',
        '',
      ].join('\n');
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
    }
    const exportMatch = /^\/api\/sessions\/([^/]+)\/export$/.exec(path);
    if (exportMatch && method === 'GET') {
      const format = new URL(url).searchParams.get('format') ?? 'markdown';
      const json = format === 'json';
      const exportBody = json
        ? JSON.stringify({
            format: 'maharness.session.v1',
            exportedAt: new Date().toISOString(),
            session: { id: exportMatch[1], title: '卡片验证会话', mode: 'normal', provider: 'design', model: 'design-model' },
            messages: [],
          })
        : '# 卡片验证会话\n\n## 用户\n\n你好\n';
      return route.fulfill({
        status: 200,
        contentType: json ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
        headers: { 'content-disposition': `attachment; filename="session-${exportMatch[1]}.${json ? 'json' : 'md'}"` },
        body: exportBody,
      });
    }
    if (method !== 'GET') state.requests.push({ path, method, body, headers: request.headers() });
    const coding = handleCodingApi(path, method, body, state, new URL(url).searchParams);
    if (coding.handled) return route.fulfill({ status: coding.status ?? 200, json: coding.data ?? {} });
    const cards = handleCardsApi(url, method, body, state);
    if (cards.handled) return route.fulfill({ json: cards.data ?? {} });
    const app = handleAppApi(path, method, body, state);
    return route.fulfill({ json: app.data ?? {} });
  });
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  return state;
}

test('聊天交互卡片：question 选项+自由文本、secret 密码输入不落页面', async ({ page }) => {
  const state = await setup(page);
  await expect(page.getByTestId('session-cards')).toBeVisible();
  await expect(page.getByText('选择登录重定向方案')).toBeVisible();
  await page.getByRole('button', { name: /方案 A/ }).click();
  await page.getByLabel('自由回答').fill('保留旧链接兼容');
  await page.getByRole('button', { name: '提交回答' }).click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/cards/card_q1/respond'))
    .toMatchObject({ method: 'POST', headers: { 'x-maharness-card-token': 'tok_q1' } });
  const answerRequest = state.requests.find((item) => item.path === '/api/cards/card_q1/respond');
  expect(answerRequest?.body).toMatchObject({ answer: { optionId: 'a', text: '保留旧链接兼容' } });
  await expect(page.getByText('选择登录重定向方案')).toHaveCount(0);

  const secretInput = page.getByLabel(/密钥值/);
  await expect(secretInput).toHaveAttribute('type', 'password');
  await secretInput.fill('ghp_e2e_secret_value');
  await page.getByRole('button', { name: '安全保存' }).click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/cards/card_s1/respond'))
    .toMatchObject({ body: { value: 'ghp_e2e_secret_value' } });
  await expect(page.getByText('请填写 GitHub Token')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('ghp_e2e_secret_value');
});

test('交互卡片键盘全链路：Tab 顺序、方向键选项、Ctrl+Enter 提交与密码显隐', async ({ page }) => {
  const state = await setup(page);
  const question = page.getByTestId('card-question');
  await expect(question).toBeVisible();
  const optionA = page.getByRole('button', { name: /方案 A/ });
  const optionB = page.getByRole('button', { name: /方案 B/ });
  const freeText = page.getByLabel('自由回答');
  await optionA.focus();
  await expect(optionA).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(optionB).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(freeText).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(question.getByRole('button', { name: '取消' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(question.getByRole('button', { name: '提交回答' })).toBeFocused();
  await expect(question.getByRole('button', { name: '提交回答' })).toHaveAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter');

  await optionA.focus();
  await page.keyboard.press('ArrowDown');
  await expect(optionB).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(optionB).toHaveAttribute('aria-pressed', 'true');
  await freeText.fill('键盘提交');
  await freeText.press('Control+Enter');
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/cards/card_q1/respond'))
    .toMatchObject({ body: { answer: { optionId: 'b', text: '键盘提交' } } });
  await expect(question).toHaveCount(0);

  const secretInput = page.getByLabel(/密钥值/);
  await expect(secretInput).toHaveAttribute('type', 'password');
  const showSecret = page.getByRole('button', { name: '显示密钥' });
  await showSecret.focus();
  await page.keyboard.press('Space');
  await expect(secretInput).toHaveAttribute('type', 'text');
  await expect(page.getByRole('button', { name: '隐藏密钥' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Shift+Tab');
  await expect(secretInput).toBeFocused();
  await secretInput.fill('ghp_keyboard_e2e');
  await secretInput.press('Enter');
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/cards/card_s1/respond'))
    .toMatchObject({ body: { value: 'ghp_keyboard_e2e' } });
  await expect(page.getByTestId('card-secret')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('ghp_keyboard_e2e');
});

test('编码会话面板：查看 diff、审批卡批准外发、生成 PR 审批卡与新建会话', async ({ page }) => {
  const state = await setup(page);
  await page.locator('.ms-nav-item').filter({ hasText: '编码会话' }).click();
  await expect(page.getByTestId('coding-sessions-panel')).toBeVisible();
  await expect(page.getByTestId('coding-session-cs_1')).toBeVisible();
  await expect(page.getByRole('heading', { name: '修复登录' })).toBeVisible();
  await expect(page.getByTestId('coding-session-summary')).toContainText('D:/data/coding/cs_1/worktree');
  await expect(page.locator('span[title="src/login.ts"]')).toBeVisible();
  await page.getByText(/查看统一 diff/).click();
  await expect(page.getByTestId('coding-diff-text')).toContainText('redirect to /home');

  await page.getByRole('button', { name: '批准执行' }).click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/cards/card_a1/respond'))
    .toMatchObject({
      body: { approved: true },
      headers: { 'x-maharness-card-token': 'tok_a1' },
    });

  await page.getByRole('button', { name: '创建 PR' }).click();
  await page.getByRole('button', { name: '生成审批卡' }).click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/coding/sessions/cs_1/actions/pr'))
    .toMatchObject({
      body: { baseBranch: 'main', title: 'maharness: 修复登录' },
    });
  await expect(page.getByText(/创建 Pull Request：pr/)).toBeVisible();

  await page.getByLabel('会话标题').fill('E2E 新任务');
  await page.getByRole('button', { name: '新建编码会话' }).click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/coding/sessions' && item.method === 'POST'))
    .toMatchObject({
      body: { workspaceId: 'ws1', title: 'E2E 新任务', sessionId: 'e2e-chat' },
    });
});

test('工作台卡片提醒展示并跳转编码会话', async ({ page }) => {
  await setup(page);
  await page.locator('.ms-nav-item').filter({ hasText: '工作台' }).click();
  await expect(page.getByTestId('workbench-card-reminder')).toBeVisible();
  await expect(page.getByText('待处理卡片')).toBeVisible();
  await expect(page.getByTestId('workbench-card-reminder')).toContainText('选择登录重定向方案');
  await page.getByTestId('workbench-card-card_e1').click();
  await expect(page.getByTestId('coding-sessions-panel')).toBeVisible();
});

async function forkBranchForExport(page: Page) {
  const state = await setup(page);
  await page.getByTestId('session-actions-menu').click();
  await page.getByRole('menuitem', { name: '创建分支会话' }).click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/sessions/e2e-chat/fork'))
    .toMatchObject({
      method: 'POST',
    });
  await expect(page.locator('.chat-session-title')).toContainText('卡片验证会话 · 分支');
  await expect(page.getByTestId('session-actions-menu')).toBeEnabled();
  return state;
}

// 每次测试只触发一次 Blob 下载：Chromium 对同页连续多个程序化下载会触发“多文件下载”拦截，
// 这不是产品缺陷（真实用户逐次点击时浏览器会提示允许），拆开测试即可在 Linux CI 校验文件内容。
test('会话分支与导出：创建分支后导出 Markdown 文件', async ({ page }) => {
  await forkBranchForExport(page);
  await page.getByTestId('session-actions-menu').click();
  const mdItem = page.getByTestId('export-md-action');
  await expect(mdItem).toBeEnabled();
  const [mdDownload] = await Promise.all([page.waitForEvent('download'), mdItem.click()]);
  expect(mdDownload.suggestedFilename()).toBe('session-e2e-fork.md');
  // Playwright 1.63 的 Windows headless shell 会取消 Blob 下载落盘（path() 报 canceled），
  // 与 bubble-menu.spec.ts 保持一致：Windows 只验证浏览器确实发起下载，内容校验留给 Linux CI。
  if (process.platform !== 'win32') {
    expect(readFileSync(await mdDownload.path(), 'utf8')).toContain('## 用户');
  }
});

test('会话分支与导出：创建分支后导出 JSON 文件', async ({ page }) => {
  await forkBranchForExport(page);
  await page.getByTestId('session-actions-menu').click();
  const jsonItem = page.getByTestId('export-json-action');
  await expect(jsonItem).toBeEnabled();
  const [jsonDownload] = await Promise.all([page.waitForEvent('download'), jsonItem.click()]);
  expect(jsonDownload.suggestedFilename()).toBe('session-e2e-fork.json');
  if (process.platform !== 'win32') {
    expect(JSON.parse(readFileSync(await jsonDownload.path(), 'utf8'))).toMatchObject({ format: 'maharness.session.v1' });
  }
});

function branchTestMessages() {
  return [
    { id: 'm-u1', role: 'user', content: '第一个问题', createdAt: now, tokensIn: 0, tokensOut: 0, cost: 0 },
    { id: 'm-a1', role: 'assistant', content: '第一个答复', createdAt: now + 1, tokensIn: 0, tokensOut: 0, cost: 0 },
    { id: 'm-u2', role: 'user', content: '第二个问题', createdAt: now + 2, tokensIn: 0, tokensOut: 0, cost: 0 },
    { id: 'm-a2', role: 'assistant', content: '第二个答复', createdAt: now + 3, tokensIn: 0, tokensOut: 0, cost: 0 },
  ];
}

test('消息级会话分支：从指定用户消息创建分支，只复制到该消息（含）', async ({ page }) => {
  const state = await setup(page, branchTestMessages());
  const userBubbles = page.getByTestId('msg-bubble-user');
  await expect(userBubbles).toHaveCount(2);
  await userBubbles.nth(1).click({ button: 'right' });
  await expect(page.getByTestId('menu-branch')).toBeVisible();
  await page.getByTestId('menu-branch').click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/sessions/e2e-chat/fork'))
    .toMatchObject({ method: 'POST', body: { messageId: 'm-u2', boundary: 'through' } });
  await expect(page.locator('.chat-session-title')).toContainText('卡片验证会话 · 分支');
  await expect(page.getByTestId('msg-bubble-user')).toHaveCount(2);
  await expect(page.getByText('第二个问题')).toBeVisible();
});

test('消息级编辑重发：before 边界建新分支并在新会话自动发送修改后内容', async ({ page }) => {
  const state = await setup(page, branchTestMessages());
  await page.getByTestId('msg-bubble-user').nth(1).click({ button: 'right' });
  await page.getByTestId('menu-edit-resend').click();
  await expect(page.getByTestId('message-edit-dialog')).toBeVisible();
  await expect(page.getByTestId('message-edit-input')).toHaveValue('第二个问题');
  await page.getByTestId('message-edit-input').fill('修改后的问题');
  await page.getByTestId('message-edit-submit').click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/sessions/e2e-chat/fork'))
    .toMatchObject({ method: 'POST', body: { messageId: 'm-u2', boundary: 'before' } });
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/v2/sessions/e2e-edit-fork/runs'))
    .toMatchObject({ method: 'POST', body: { message: '修改后的问题' } });
  await expect(page.locator('.chat-session-title')).toContainText('卡片验证会话 · 编辑分支');
  await expect(page.getByTestId('message-edit-dialog')).toHaveCount(0);
  await expect(page.getByTestId('msg-bubble-user')).toHaveCount(2);
  await expect(page.getByTestId('msg-bubble-user').last()).toContainText('修改后的问题');
  await expect(page.locator('body')).not.toContainText('第二个问题');
  await expect(page.getByText('已收到修改后的问题')).toBeVisible();
});

test('编码会话 v2：合并回基准分支生成审批卡，清理 worktree 需复述分支名', async ({ page }) => {
  const state = await setup(page);
  await page.locator('.ms-nav-item').filter({ hasText: '编码会话' }).click();
  await expect(page.getByTestId('coding-session-cs_1')).toBeVisible();
  await page.getByRole('button', { name: '合并回基准分支' }).click();
  await expect(page.getByLabel('合并基准分支')).toHaveValue('main');
  await expect(page.getByLabel('远端名')).toHaveCount(0);
  await page.getByRole('button', { name: '生成审批卡' }).click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/coding/sessions/cs_1/actions/merge'))
    .toMatchObject({
      method: 'POST',
      body: { baseBranch: 'main' },
    });
  await expect(page.getByText('合并回基准分支：merge')).toBeVisible();

  await page.getByRole('button', { name: '清理 worktree 与分支' }).click();
  const confirmButton = page.getByRole('button', { name: '确认清理' });
  await expect(confirmButton).toBeDisabled();
  await page.getByLabel('输入分支名确认清理').fill('maharness/coding-cs_1');
  await expect(confirmButton).toBeEnabled();
  await confirmButton.click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/coding/sessions/cs_1' && item.method === 'DELETE'))
    .toMatchObject({ body: { confirmBranch: 'maharness/coding-cs_1' } });
});

test('编码会话 2.1：搜索筛选、单轮 diff/回滚确认、合并冲突提示与重试', async ({ page }) => {
  const state = await setup(page);
  await page.locator('.ms-nav-item').filter({ hasText: '编码会话' }).click();
  await expect(page.getByTestId('coding-session-cs_1')).toBeVisible();
  await expect(page.getByTestId('coding-session-cs_2')).toBeVisible();

  await page.getByLabel('搜索编码会话').fill('清理');
  await expect(page.getByTestId('coding-session-cs_1')).toHaveCount(0);
  await expect(page.getByTestId('coding-session-cs_2')).toBeVisible();
  await page.getByLabel('按状态筛选编码会话').selectOption('active');
  await expect(page.getByText(/没有匹配「清理」的编码会话/)).toBeVisible();
  await page.getByLabel('按状态筛选编码会话').selectOption('all');
  await page.getByRole('button', { name: '清除搜索' }).click();
  await expect(page.getByTestId('coding-session-cs_1')).toBeVisible();
  await page.getByTestId('coding-session-cs_1').click();
  await expect(page.getByRole('heading', { name: '修复登录' })).toBeVisible();

  await expect(page.getByTestId('coding-round-rd_1')).toBeVisible();
  await page.getByRole('button', { name: '查看本轮 diff' }).click();
  await expect(page.getByTestId('coding-round-diff-rd_1')).toBeVisible();
  await expect(page.getByTestId('coding-round-diff-text-rd_1')).toContainText('+redirect');
  await page.getByRole('button', { name: '回滚到此轮之前' }).click();
  await expect(page.getByTestId('coding-rollback-confirm-rd_1')).toContainText('主工作区不受影响');
  await page.getByRole('button', { name: '确认回滚' }).click();
  await expect
    .poll(() => state.requests.find((item) => item.path === '/api/coding/sessions/cs_1/rounds/rd_1/rollback'))
    .toMatchObject({ method: 'POST', body: { confirm: true } });
  await expect(page.getByTestId('coding-round-rd_1')).toContainText('已回滚');

  await page.getByRole('button', { name: '合并回基准分支' }).click();
  await page.getByLabel('合并基准分支').fill('conflict');
  await page.getByRole('button', { name: '生成审批卡' }).click();
  await expect(page.getByTestId('coding-merge-conflicts')).toBeVisible();
  await expect(page.getByTestId('coding-merge-conflicts')).toContainText('src/shared.ts');
  await expect(page.getByTestId('coding-merge-conflicts')).toContainText('主工作区未被改动');
  await page.getByLabel('合并基准分支').fill('main');
  await page.getByRole('button', { name: '重新检查冲突并重试' }).click();
  await expect
    .poll(() => state.requests.filter((item) => item.path === '/api/coding/sessions/cs_1/actions/merge').at(-1))
    .toMatchObject({ body: { baseBranch: 'main' } });
  await expect(page.getByText('已生成审批卡，请在下方审批。')).toBeVisible();
});
