import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const LIMITS = { factsPerTenant: 500, blocksPerTenant: 32, factTextMax: 1000, blockNameMax: 64, blockContentMax: 2000 };

interface FactFixture {
  id: string;
  text: string;
  ts: number;
  source: 'user' | 'agent' | 'import';
  confidence: number;
  expiresAt?: number;
  revokedAt?: number;
  conflictsWith: string[];
  pinned: boolean;
  tenantId: string;
}

function factStatus(fact: FactFixture, now = Date.now()): 'active' | 'expired' | 'revoked' {
  if (fact.revokedAt) return 'revoked';
  if (fact.expiresAt !== undefined && fact.expiresAt <= now) return 'expired';
  return 'active';
}

function view(fact: FactFixture, now = Date.now()) {
  return { ...fact, status: factStatus(fact, now) };
}

async function setupMemoryPage(page: Page, options: { conflicts?: boolean } = {}) {
  const now = Date.now();
  let seq = 0;
  let conflicts: { id: string; aId: string; bId: string }[] = [];
  let facts: FactFixture[] = [
    {
      id: 'f1',
      text: '实验记录默认结论先行',
      ts: now - 60_000,
      source: 'user',
      confidence: 0.9,
      conflictsWith: [],
      pinned: false,
      tenantId: 'local',
    },
    {
      id: 'f2',
      text: '回复使用中文',
      ts: now - 120_000,
      source: 'user',
      confidence: 1,
      conflictsWith: [],
      pinned: true,
      tenantId: 'local',
    },
    {
      id: 'f3',
      text: '过期的旧偏好',
      ts: now - 180_000,
      source: 'agent',
      confidence: 0.7,
      expiresAt: now - 1000,
      conflictsWith: [],
      pinned: false,
      tenantId: 'local',
    },
    {
      id: 'f4',
      text: '已撤回的偏好',
      ts: now - 240_000,
      source: 'user',
      confidence: 0.8,
      revokedAt: now - 2000,
      conflictsWith: [],
      pinned: false,
      tenantId: 'local',
    },
  ];
  if (options.conflicts) {
    facts = [
      ...facts,
      {
        id: 'c-a',
        text: '实验报告封面使用蓝色模板',
        ts: now - 10_000,
        source: 'user',
        confidence: 0.9,
        conflictsWith: ['c-b'],
        pinned: false,
        tenantId: 'local',
      },
      {
        id: 'c-b',
        text: '实验报告封面使用绿色模板',
        ts: now - 20_000,
        source: 'agent',
        confidence: 0.75,
        conflictsWith: ['c-a'],
        pinned: false,
        tenantId: 'local',
      },
      {
        id: 'd-a',
        text: '周报在周五下午发送',
        ts: now - 30_000,
        source: 'user',
        confidence: 0.85,
        conflictsWith: ['d-b'],
        pinned: false,
        tenantId: 'local',
      },
      {
        id: 'd-b',
        text: '周报在周一上午发送',
        ts: now - 40_000,
        source: 'import',
        confidence: 0.8,
        conflictsWith: ['d-a'],
        pinned: false,
        tenantId: 'local',
      },
    ];
    conflicts = [
      { id: 'conf-1', aId: 'c-a', bId: 'c-b' },
      { id: 'conf-2', aId: 'd-a', bId: 'd-b' },
    ];
  }
  let blocks = [{ name: 'user-preferences', content: '回复中文，结论先行', ts: now - 300_000 }];
  const conflictPayload = () => {
    const items = conflicts
      .map((conflict) => {
        const a = facts.find((fact) => fact.id === conflict.aId);
        const b = facts.find((fact) => fact.id === conflict.bId);
        return a && b ? { id: conflict.id, a: view(a), b: view(b) } : null;
      })
      .filter((item): item is { id: string; a: ReturnType<typeof view>; b: ReturnType<typeof view> } => Boolean(item));
    return { conflicts: items, count: items.length };
  };
  const mutations: { path: string; method: string; body: Record<string, unknown> }[] = [];
  const stats = () => {
    const current = facts.map((fact) => view(fact));
    return {
      total: current.length,
      active: current.filter((fact) => fact.status === 'active').length,
      pinned: current.filter((fact) => fact.pinned && fact.status === 'active').length,
      expired: current.filter((fact) => fact.status === 'expired').length,
      revoked: current.filter((fact) => fact.status === 'revoked').length,
      blocks: blocks.length,
      limits: LIMITS,
    };
  };
  const listResponse = (url: URL) => {
    const q = (url.searchParams.get('q') ?? '').trim();
    const filter = url.searchParams.get('filter') ?? 'all';
    const listed = facts
      .map((fact) => view(fact))
      .filter((fact) => !q || fact.text.includes(q))
      .filter((fact) => {
        if (filter === 'all') return true;
        if (filter === 'pinned') return fact.pinned && fact.status === 'active';
        return fact.status === filter;
      });
    return { facts: listed, total: listed.length, stats: stats() };
  };
  const mutationResponse = (fact: FactFixture) => ({ fact: view(fact), stats: stats() });

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    let body: Record<string, unknown> = {};
    if (method !== 'GET' && method !== 'DELETE') {
      try {
        body = (request.postDataJSON() as Record<string, unknown>) ?? {};
      } catch {
        body = {};
      }
    }
    if (method !== 'GET') mutations.push({ path, method, body });

    if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: '' });
    if (path === '/api/memory' && method === 'GET') return route.fulfill({ json: listResponse(url) });
    if (path === '/api/memory/blocks' && method === 'GET') return route.fulfill({ json: { blocks, stats: stats() } });
    if (path === '/api/memory/conflicts' && method === 'GET') return route.fulfill({ json: conflictPayload() });
    if (path === '/api/memory/export' && method === 'GET') {
      const format = url.searchParams.get('format') === 'markdown' ? 'markdown' : 'json';
      const exported = {
        format: 'maharness.memory.bundle',
        version: 1,
        exportedAt: now,
        facts: facts.map((fact) => ({ ...fact, status: factStatus(fact) })),
        blocks,
        integrity: { algorithm: 'sha256', digest: 'e2e-checksum' },
      };
      if (format === 'markdown') {
        return route.fulfill({
          contentType: 'text/markdown; charset=utf-8',
          headers: {
            'Content-Disposition': 'attachment; filename="maharness-memory-2026-12-27.md"',
            'X-Memory-Export-Format': 'markdown',
          },
          body: `# 长期记忆导出\n\n${facts.map((fact) => `- ${fact.text}`).join('\n')}\n`,
        });
      }
      return route.fulfill({
        contentType: 'application/json; charset=utf-8',
        headers: {
          'Content-Disposition': 'attachment; filename="maharness-memory-2026-12-27.json"',
          'X-Memory-Export-Format': 'json',
        },
        body: JSON.stringify(exported),
      });
    }
    if (path === '/api/memory/import/preview' && method === 'POST') {
      const incoming = JSON.parse(String(body.bundle ?? '{}')) as {
        facts?: { id: string; text: string }[];
        blocks?: { name: string; content: string }[];
      };
      const strategy = typeof body.strategy === 'string' ? body.strategy : 'merge';
      const items = [
        ...(incoming.facts ?? []).map((fact) => {
          const existing = facts.find((item) => item.id === fact.id);
          return {
            type: 'fact',
            key: fact.id,
            kind: existing ? 'id_conflict' : 'new',
            incoming: { ...fact, source: 'import', confidence: 0.8, conflictsWith: [], pinned: false, tenantId: 'local', status: 'active' },
            ...(existing ? { existing: view(existing) } : {}),
            action: existing ? (strategy === 'overwrite' ? 'replace' : 'skip') : 'add',
            allowedActions: existing ? ['skip', 'replace', 'merge_into_existing', 'add_as_copy'] : ['add', 'skip'],
            reason: existing ? '已有相同 id' : undefined,
          };
        }),
        ...(incoming.blocks ?? []).map((block) => {
          const existing = blocks.find((item) => item.name === block.name);
          return {
            type: 'block',
            key: block.name,
            kind: existing ? 'block_conflict' : 'block_new',
            incoming: { ...block, ts: now },
            ...(existing ? { existing: { ...existing } } : {}),
            action: existing ? (strategy === 'overwrite' ? 'replace' : 'skip') : 'add',
            allowedActions: existing ? ['skip', 'replace'] : ['add', 'skip'],
          };
        }),
      ];
      const count = (action: string) => items.filter((item) => item.action === action).length;
      return route.fulfill({
        json: {
          format: 'maharness.memory.bundle',
          version: 1,
          exportedAt: now,
          warnings: [],
          strategy,
          items,
          counts: {
            factsTotal: incoming.facts?.length ?? 0,
            blocksTotal: incoming.blocks?.length ?? 0,
            add: count('add'),
            replace: count('replace'),
            merge: count('merge_into_existing'),
            copy: count('add_as_copy'),
            skip: count('skip'),
            conflicts: items.filter((item) => item.kind === 'id_conflict' || item.kind === 'block_conflict').length,
          },
          quota: {
            factsBefore: facts.length,
            factsAfter: facts.length + count('add'),
            factLimit: LIMITS.factsPerTenant,
            blocksBefore: blocks.length,
            blocksAfter: blocks.length + count('add'),
            blockLimit: LIMITS.blocksPerTenant,
            exceeded: facts.length + count('add') > LIMITS.factsPerTenant,
          },
        },
      });
    }
    if (path === '/api/memory/import' && method === 'POST') {
      const incoming = JSON.parse(String(body.bundle ?? '{}')) as {
        facts?: { id: string; text: string }[];
        blocks?: { name: string; content: string }[];
      };
      let added = 0;
      let skipped = 0;
      let blocksAdded = 0;
      for (const fact of incoming.facts ?? []) {
        if (facts.some((item) => item.id === fact.id || item.text === fact.text)) {
          skipped += 1;
          continue;
        }
        facts = [
          {
            id: fact.id,
            text: fact.text,
            ts: Date.now(),
            source: 'import',
            confidence: 0.8,
            conflictsWith: [],
            pinned: false,
            tenantId: 'local',
          },
          ...facts,
        ];
        added += 1;
      }
      for (const block of incoming.blocks ?? []) {
        if (blocks.some((item) => item.name === block.name)) continue;
        blocks = [...blocks, { name: block.name, content: block.content, ts: Date.now() }];
        blocksAdded += 1;
      }
      return route.fulfill({
        json: {
          summary: { format: 'maharness.memory.bundle', added, replaced: 0, merged: 0, skipped, blocksAdded, blocksReplaced: 0 },
          warnings: [],
          stats: stats(),
        },
      });
    }
    if (path === '/api/memory/conflicts/resolve' && method === 'POST') {
      const aId = String(body.aId ?? '');
      const bId = String(body.bId ?? '');
      const action = String(body.action ?? '');
      const conflict = conflicts.find((item) => (item.aId === aId && item.bId === bId) || (item.aId === bId && item.bId === aId));
      if (!conflict) return route.fulfill({ status: 409, json: { error: '这两条记忆之间没有待解决的冲突引用' } });
      const a = facts.find((fact) => fact.id === aId);
      const b = facts.find((fact) => fact.id === bId);
      if (!a || !b) return route.fulfill({ status: 404, json: { error: '冲突记忆不存在' } });
      const clearLink = (target: FactFixture) => {
        target.conflictsWith = [];
        conflicts = conflicts.filter((item) => item.id !== conflict.id);
        for (const fact of facts) fact.conflictsWith = fact.conflictsWith.filter((id) => id !== target.id);
      };
      if (action === 'keep_a') {
        b.revokedAt = Date.now();
        clearLink(b);
      } else if (action === 'keep_b') {
        a.revokedAt = Date.now();
        clearLink(a);
      } else if (action === 'merge') {
        a.text = String(body.text ?? `${a.text}；${b.text}`);
        a.ts = Date.now();
        b.revokedAt = Date.now();
        clearLink(b);
      } else if (action === 'dismiss') {
        a.conflictsWith = a.conflictsWith.filter((id) => id !== b.id);
        b.conflictsWith = b.conflictsWith.filter((id) => id !== a.id);
        conflicts = conflicts.filter((item) => item.id !== conflict.id);
      }
      return route.fulfill({ json: { action, a: view(a), b: view(b), stats: stats() } });
    }
    if (path === '/api/memory/facts' && method === 'POST') {
      const text = String(body.text ?? '');
      if (text.includes('sk-')) {
        return route.fulfill({ status: 422, json: { error: '记忆内容看起来包含凭据或私钥，已拒绝保存' } });
      }
      const created: FactFixture = {
        id: `f-new-${++seq}`,
        text,
        ts: Date.now(),
        source: 'user',
        confidence: typeof body.confidence === 'number' ? body.confidence : 0.8,
        pinned: body.pinned === true,
        conflictsWith: [],
        tenantId: 'local',
      };
      if (typeof body.expiresAt === 'number') created.expiresAt = body.expiresAt;
      facts = [created, ...facts];
      return route.fulfill({ json: mutationResponse(created) });
    }
    if (path === '/api/memory/cleanup' && method === 'POST') {
      const ids = facts.filter((fact) => factStatus(fact) !== 'active').map((fact) => fact.id);
      facts = facts.filter((fact) => factStatus(fact) === 'active');
      return route.fulfill({ json: { removed: ids.length, ids, stats: stats() } });
    }
    if (/^\/api\/memory\/facts\/[^/]+\/(revoke|restore)$/.test(path) && method === 'POST') {
      const [, , , , id, action] = path.split('/').map((part) => decodeURIComponent(part));
      const target = facts.find((fact) => fact.id === id);
      if (!target) return route.fulfill({ status: 404, json: { error: '记忆不存在' } });
      if (action === 'revoke') target.revokedAt = Date.now();
      else delete target.revokedAt;
      return route.fulfill({ json: mutationResponse(target) });
    }
    if (/^\/api\/memory\/facts\/[^/]+$/.test(path)) {
      const id = decodeURIComponent(path.split('/')[4] ?? '');
      const target = facts.find((fact) => fact.id === id);
      if (!target) return route.fulfill({ status: 404, json: { error: '记忆不存在' } });
      if (method === 'DELETE') {
        facts = facts.filter((fact) => fact.id !== id);
        return route.fulfill({ json: { removed: id, count: 1, stats: stats() } });
      }
      if (method === 'PATCH') {
        if (typeof body.text === 'string') target.text = body.text;
        if (typeof body.confidence === 'number') target.confidence = body.confidence;
        if (typeof body.pinned === 'boolean') target.pinned = body.pinned;
        if (body.expiresAt === null) delete target.expiresAt;
        else if (typeof body.expiresAt === 'number') target.expiresAt = body.expiresAt;
        target.ts = Date.now();
        return route.fulfill({ json: mutationResponse(target) });
      }
    }
    if (/^\/api\/memory\/blocks\/[^/]+$/.test(path)) {
      const name = decodeURIComponent(path.split('/')[4] ?? '');
      if (method === 'PUT') {
        const content = String(body.content ?? '');
        const existing = blocks.find((block) => block.name === name);
        if (existing) Object.assign(existing, { content, ts: Date.now() });
        else blocks = [...blocks, { name, content, ts: Date.now() }];
        return route.fulfill({ json: { blocks, stats: stats() } });
      }
      if (method === 'DELETE') {
        blocks = blocks.filter((block) => block.name !== name);
        return route.fulfill({ json: { removed: name, blocks, stats: stats() } });
      }
    }

    const session = {
      id: 'design-1',
      title: '设计检查',
      mode: 'normal',
      provider: 'design',
      model: 'design-model',
      pinned: 0,
      archived: 0,
      updatedAt: now,
      createdAt: now,
      workspaceId: 'ws-1',
    };
    let data: unknown = {};
    if (path === '/api/commands/list') data = { commands: [] };
    else if (path === '/api/sessions') data = [session];
    else if (/\/messages$/.test(path)) data = [];
    else if (/\/checkpoint$/.test(path)) data = { exists: false };
    else if (path === '/api/models') data = [{ id: 'design@design-model', provider: 'design', model: 'design-model', label: '设计模型' }];
    else if (path === '/api/providers') data = [];
    else if (path === '/api/items') data = { items: [], projects: [] };
    else if (path === '/api/workbench/summary')
      data = {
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
        },
      };
    else if (path === '/api/automations') data = { automations: [], occurrences: [] };
    else if (path === '/api/v2/runs') data = [];
    else if (path === '/api/config')
      data = {
        revision: 'config-1',
        context: { maxTokens: 60000 },
        cache: { l1Threshold: 0.58, l2TtlMin: 30 },
        agent: { fallbackProviders: [], maxTurns: 30 },
        provider: {},
        taskTypes: ['默认'],
        routingTargets: [],
      };
    else if (path === '/api/stats')
      data = {
        overview: { sessions: 1, messages: 0, tokensIn: 0, tokensOut: 0, cost: 0, truncations: 0 },
        process: { steps: 0, llmCalls: 0, toolCalls: 0, cost: 0 },
        context: {
          maxTokens: 60000,
          quality: {
            injections: 0,
            compactions: 0,
            truncations: 0,
            modelRoutes: 0,
            reasoningHints: 0,
            toolDefinitions: 0,
            toolDefBytes: 0,
          },
        },
        cache: {
          l1Enabled: true,
          l1Threshold: 0.58,
          l2TtlMin: 30,
          l1: { hits: 0, misses: 0, rate: 0 },
          l2: { hits: 0, misses: 0, rate: 0 },
          l3: { hits: 0, tokens: 0, realHits: 0, realTokens: 0, realMissTokens: 0, realRate: 0 },
          overall: { served: 0, rate: 0 },
          savedCost: 0,
        },
      };
    else if (path === '/api/plugins') data = [];
    else if (path === '/api/plugins/diagnostics') data = [];
    else if (path === '/api/nav') data = { items: [] };
    else if (path === '/api/trace/stats') data = { trace: {}, cache: {}, l1Enabled: true };
    else if (path === '/api/personas') data = [];
    else if (path === '/api/security')
      data = {
        bind: '127.0.0.1:3000',
        mutationAuthRequired: true,
        mutationTokenHeader: 'x-maharness-token',
        approvalTokenRequired: true,
        masterKey: { state: 'ready', available: true },
        credentials: { broken: [] },
        policy: {},
      };
    else if (path === '/api/skills') data = { installed: [], market: [] };
    else if (path === '/api/skills/market/search') data = { ok: true, total: 0, page: 1, pageSize: 20, items: [] };
    else if (path === '/api/skills/lock') data = { skills: [] };
    else if (path === '/api/rules')
      data = {
        globalFiles: [],
        projectFiles: [],
        policy: [],
        errors: [],
        promptChars: 0,
        policyRevisions: { global: 'g1', project: 'p1' },
        ruleFileRevisions: { global: {}, project: {} },
      };
    else if (path === '/api/workspaces') data = [{ id: 'ws-1', path: 'D:/workspace', current: true }];
    else if (path === '/api/v2/workspace/permissions') data = { profile: 'standard', revision: 0, workspace: 'D:/workspace' };
    else if (path === '/api/files/tree') data = { entries: [] };
    else if (path === '/api/git/status') data = { repo: false, branch: '', ahead: 0, staged: [], changes: [] };
    else if (path === '/api/document')
      data = {
        document: true,
        search: false,
        ocr: { image: false, pdf: false, config: { command: '', args: ['{file}', 'stdout'], pdfCommand: '', pdfArgs: [] } },
      };
    else if (path === '/api/cache/hints') data = { hints: [] };
    return route.fulfill({ json: data });
  });

  await page.goto('/');
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  return { mutations };
}

async function openMemory(page: Page) {
  if (await page.getByRole('button', { name: '设置', exact: true }).isVisible()) {
    await page.getByRole('button', { name: '设置', exact: true }).click();
  } else {
    await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
  }
  await expect(page.getByRole('tab', { name: '通用', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '记忆', exact: true }).click();
  await expect(page.getByTestId('memory-section')).toBeVisible();
  await expect(page.getByTestId('memory-fact-f1')).toBeVisible();
}

test('记忆管理：检索筛选、新建编辑、置顶撤回、删除与批量清理', async ({ page }) => {
  const { mutations } = await setupMemoryPage(page);
  await openMemory(page);

  const factsCard = page.getByTestId('memory-facts-card');
  await expect(factsCard).toBeVisible();
  await expect(page.getByTestId('memory-stats-strip')).toContainText('4 / 500');
  await expect(page.getByTestId('memory-fact-f4')).toContainText('已撤回');

  await page.getByRole('textbox', { name: '搜索长期记忆' }).fill('实验记录');
  await expect(page.getByTestId('memory-fact-f1')).toBeVisible();
  await expect(page.getByTestId('memory-fact-f2')).toHaveCount(0);
  await page.getByRole('textbox', { name: '搜索长期记忆' }).fill('');

  await page.getByRole('combobox', { name: '记忆筛选' }).click();
  await page.getByRole('option', { name: '已过期' }).click();
  await expect(page.getByTestId('memory-fact-f3')).toBeVisible();
  await expect(page.getByTestId('memory-fact-f1')).toHaveCount(0);
  await page.getByRole('combobox', { name: '记忆筛选' }).click();
  await page.getByRole('option', { name: '全部' }).click();
  await expect(page.getByTestId('memory-fact-f1')).toBeVisible();

  await page.getByRole('button', { name: '新建记忆' }).click();
  const createForm = page.getByTestId('memory-fact-form');
  await createForm.getByLabel('记忆内容').fill('新增长期偏好');
  await createForm.getByRole('button', { name: '保存记忆' }).click();
  await expect(page.getByTestId('memory-fact-form')).toHaveCount(0);
  const created = page.getByTestId('memory-fact-f-new-1');
  await expect(created).toContainText('新增长期偏好');

  await created.getByRole('button', { name: '置顶', exact: true }).click();
  await expect(created).toContainText('已置顶');
  await created.getByRole('button', { name: '编辑' }).click();
  await created.getByLabel('记忆内容').fill('修改后的长期偏好');
  await created.getByRole('button', { name: '保存修改' }).click();
  await expect(created).toContainText('修改后的长期偏好');

  await created.getByRole('button', { name: '撤回' }).click();
  await expect(created).toHaveAttribute('data-status', 'revoked');
  await created.getByRole('button', { name: '恢复' }).click();
  await expect(created).toHaveAttribute('data-status', 'active');

  await created.getByRole('button', { name: '删除' }).click();
  const deleteDialog = page.getByRole('alertdialog');
  await expect(deleteDialog).toContainText('永久删除这条长期记忆？');
  await deleteDialog.getByRole('button', { name: '永久删除' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByTestId('memory-fact-f-new-1')).toHaveCount(0);

  await page.getByRole('button', { name: /清理过期与撤回/ }).click();
  const cleanupDialog = page.getByRole('alertdialog');
  await expect(cleanupDialog).toContainText('将永久删除 1 条已过期、1 条已撤回的记忆');
  await cleanupDialog.getByRole('button', { name: '清理 2 条' }).click();
  await expect(page.getByTestId('memory-fact-f3')).toHaveCount(0);
  await expect(page.getByTestId('memory-fact-f4')).toHaveCount(0);
  await expect(page.getByTestId('memory-fact-count')).toHaveText('共 2 条长期记忆');

  expect(mutations.some((item) => item.path === '/api/memory/facts' && item.method === 'POST')).toBe(true);
  expect(mutations.some((item) => item.path === '/api/memory/cleanup' && item.method === 'POST')).toBe(true);
});

test('核心记忆块：新增、编辑、删除与容量统计', async ({ page }) => {
  await setupMemoryPage(page);
  await openMemory(page);

  const blocksCard = page.getByTestId('memory-blocks-card');
  await expect(blocksCard).toContainText('user-preferences');
  await expect(blocksCard).toContainText('回复中文，结论先行');

  await blocksCard.getByRole('button', { name: '新增核心块' }).click();
  const createForm = blocksCard.getByTestId('memory-block-form');
  await createForm.getByLabel('核心块名称').fill('reply-style');
  await createForm.getByLabel('常驻内容').fill('用简洁中文回答');
  await createForm.getByRole('button', { name: '保存核心块' }).click();
  await expect(blocksCard.getByTestId('memory-block-form')).toHaveCount(0);
  await expect(blocksCard).toContainText('reply-style');
  await expect(blocksCard).toContainText('用简洁中文回答');
  await expect(page.getByTestId('memory-stats-strip')).toContainText('2 / 32');

  const row = blocksCard.locator('li', { hasText: 'reply-style' });
  await row.getByRole('button', { name: '编辑' }).click();
  const editForm = blocksCard.getByTestId('memory-block-form');
  await expect(editForm.getByLabel('核心块名称')).toHaveAttribute('readonly', '');
  await editForm.getByLabel('常驻内容').fill('用简洁中文回答，步骤优先');
  await editForm.getByRole('button', { name: '保存修改' }).click();
  await expect(blocksCard).toContainText('用简洁中文回答，步骤优先');

  await blocksCard.locator('li', { hasText: 'reply-style' }).getByRole('button', { name: '删除' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('删除核心记忆块「reply-style」？');
  await dialog.getByRole('button', { name: '删除核心块' }).click();
  await expect(blocksCard).not.toContainText('reply-style');
  await expect(page.getByTestId('memory-stats-strip')).toContainText('1 / 32');
});

test('记忆冲突面板：合并为新文本、保留一方，解决后即时刷新', async ({ page }) => {
  const { mutations } = await setupMemoryPage(page, { conflicts: true });
  await openMemory(page);

  const card = page.getByTestId('memory-conflicts-card');
  await expect(card).toContainText('待解决的记忆冲突 · 2 组');
  const first = page.getByTestId('memory-conflict-c-a-c-b');
  await expect(first).toContainText('实验报告封面使用蓝色模板');
  await expect(first).toContainText('实验报告封面使用绿色模板');
  await first.getByRole('button', { name: '合并', exact: true }).click();
  const textarea = first.getByLabel('合并后的记忆内容');
  await expect(textarea).toHaveValue('实验报告封面使用蓝色模板；实验报告封面使用绿色模板');
  await textarea.fill('实验报告封面统一使用蓝色模板');
  await first.getByRole('button', { name: '确认合并', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已合并为新的长期记忆' })).toBeVisible();
  await expect(page.getByTestId('memory-conflict-c-a-c-b')).toHaveCount(0);
  await expect(page.getByTestId('memory-conflict-d-a-d-b')).toBeVisible();
  await expect(page.getByTestId('memory-conflict-c-a-c-b')).toHaveCount(0);

  const second = page.getByTestId('memory-conflict-d-a-d-b');
  await second.getByRole('button', { name: '保留 A', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已保留所选记忆并撤回另一条' })).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(mutations.find((item) => item.path === '/api/memory/conflicts/resolve' && item.body.action === 'merge')?.body).toMatchObject({
    aId: 'c-a',
    bId: 'c-b',
    action: 'merge',
    text: '实验报告封面统一使用蓝色模板',
  });
  expect(mutations.some((item) => item.path === '/api/memory/conflicts/resolve' && item.body.action === 'keep_a')).toBe(true);
});

test('记忆导入导出：下载 JSON/Markdown、预览导入计划并确认写入', async ({ page }) => {
  const { mutations } = await setupMemoryPage(page);
  await openMemory(page);
  const card = page.getByTestId('memory-portability-card');
  await expect(card).toContainText('备份、导出与导入');

  const jsonDownload = page.waitForEvent('download');
  await card.getByRole('button', { name: '导出 JSON', exact: true }).click();
  const jsonFile = await jsonDownload;
  expect(jsonFile.suggestedFilename()).toBe('maharness-memory-2026-12-27.json');
  const jsonPath = await jsonFile.path();
  const jsonText = readFileSync(jsonPath, 'utf8');
  expect(jsonText).toContain('"format":"maharness.memory.bundle"');
  expect(jsonText).toContain('实验记录默认结论先行');

  const mdDownload = page.waitForEvent('download');
  await card.getByRole('button', { name: '导出 Markdown', exact: true }).click();
  const mdFile = await mdDownload;
  expect(mdFile.suggestedFilename()).toBe('maharness-memory-2026-12-27.md');
  expect(readFileSync(await mdFile.path(), 'utf8')).toContain('回复使用中文');

  await card.getByRole('button', { name: '导入记忆…', exact: true }).click();
  const dialog = page.getByTestId('memory-import-dialog');
  await expect(dialog).toBeVisible();
  const bundle = {
    format: 'maharness.memory.bundle',
    version: 1,
    exportedAt: Date.now(),
    facts: [
      {
        id: 'imp-1',
        text: '导入的新长期偏好',
        ts: Date.now(),
        source: 'import',
        confidence: 0.8,
        conflictsWith: [],
        pinned: false,
        tenantId: 'local',
        status: 'active',
      },
    ],
    blocks: [{ name: 'imported-block', content: '导入的核心块', ts: Date.now() }],
    integrity: { algorithm: 'sha256', digest: 'e2e' },
  };
  await dialog.getByLabel('导入内容').fill(JSON.stringify(bundle));
  await dialog.getByRole('combobox', { name: '导入策略' }).click();
  await page.getByRole('option', { name: /合并（默认）/ }).click();
  await dialog.getByRole('button', { name: '预览导入', exact: true }).click();
  const plan = dialog.getByTestId('memory-import-plan');
  await expect(plan).toContainText('导入的新长期偏好');
  await expect(plan).toContainText('imported-block');
  await expect(dialog).toContainText('共 1 条记忆 · 1 个核心块');
  await dialog.getByRole('button', { name: '确认导入', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '导入完成' })).toBeVisible();
  await expect(page.getByTestId('memory-import-dialog')).toHaveCount(0);
  await expect(page.getByTestId('memory-facts-card')).toContainText('导入的新长期偏好');
  await expect(page.getByTestId('memory-blocks-card')).toContainText('imported-block');
  expect(mutations.find((item) => item.path === '/api/memory/import/preview')?.body).toMatchObject({ strategy: 'merge' });
  expect(mutations.find((item) => item.path === '/api/memory/import' && item.body.strategy === 'merge')).toBeTruthy();
});

test('保存失败时保留表单并展示后端错误', async ({ page }) => {
  await setupMemoryPage(page);
  await openMemory(page);

  await page.getByRole('button', { name: '新建记忆' }).click();
  const form = page.getByTestId('memory-fact-form');
  await form.getByLabel('记忆内容').fill('请保存这个凭据 sk-test-secret');
  await form.getByRole('button', { name: '保存记忆' }).click();
  await expect(page.getByText('记忆内容看起来包含凭据或私钥，已拒绝保存')).toBeVisible();
  await expect(page.getByTestId('memory-fact-form')).toBeVisible();
  await expect(form.getByLabel('记忆内容')).toHaveValue('请保存这个凭据 sk-test-secret');
});
