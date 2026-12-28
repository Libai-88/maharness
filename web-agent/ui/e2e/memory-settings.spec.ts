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

interface CandidateFixture {
  id: string;
  tenantId: string;
  text: string;
  normalizedKey: string;
  kind: 'preference' | 'constraint' | 'decision' | 'identity' | 'fact' | 'lesson' | 'other';
  source: 'user' | 'agent' | 'import';
  confidence: number;
  score: number;
  status: 'pending' | 'promoted' | 'rejected' | 'duplicate' | 'expired';
  statusReason?: string;
  createdAt: number;
  updatedAt: number;
  lastSeenAt: number;
  seenCount: number;
  origin: { sessionId?: string; excerpt?: string };
  originFingerprints: string[];
  promotedFactId?: string;
  duplicateOf?: string;
  conflictsWith: { factId: string; score: number; reason: 'negation' | 'antonym' | 'value_mismatch' }[];
}

interface ForgetFixture {
  id: string;
  tenantId: string;
  factId: string;
  factText: string;
  reason: 'stale' | 'low_confidence' | 'expired';
  score: number;
  status: 'pending' | 'kept' | 'forgotten';
  createdAt: number;
  updatedAt: number;
  reviewAt: number;
  forgottenAt?: number;
  keptAt?: number;
}

function factStatus(fact: FactFixture, now = Date.now()): 'active' | 'expired' | 'revoked' {
  if (fact.revokedAt) return 'revoked';
  if (fact.expiresAt !== undefined && fact.expiresAt <= now) return 'expired';
  return 'active';
}

function view(fact: FactFixture, now = Date.now()) {
  return { ...fact, status: factStatus(fact, now) };
}

async function setupMemoryPage(page: Page, options: { conflicts?: boolean; governance?: boolean } = {}) {
  const now = Date.now();
  let seq = 0;
  let candidateSeq = 0;
  let forgetSeq = 0;
  let factRank = 0;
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
  const policy = {
    autoExtract: true,
    autoPromote: false,
    extractMode: 'auto' as string,
    promoteThreshold: 0.88,
    dedupeThreshold: 0.88,
    conflictThreshold: 0.72,
    staleDays: 90,
    lowConfidence: 0.5,
    candidateTtlDays: 30,
  };
  let candidates: CandidateFixture[] = options.governance
    ? [
        {
          id: 'cand-1',
          tenantId: 'local',
          text: '记住：周报默认周五下午发送',
          normalizedKey: '周报默认周五下午发送',
          kind: 'decision',
          source: 'user',
          confidence: 0.92,
          score: 0.95,
          status: 'pending',
          createdAt: now - 5000,
          updatedAt: now - 5000,
          lastSeenAt: now - 5000,
          seenCount: 1,
          origin: { sessionId: 'sess-1', excerpt: '记住：周报默认周五下午发送' },
          originFingerprints: ['fp-cand-1'],
          conflictsWith: [{ factId: 'f1', score: 0.78, reason: 'negation' }],
          extractor: 'llm',
          evidenceQuote: '记住：周报默认周五下午发送',
          extractorModel: 'mock-llm',
        },
        {
          id: 'cand-2',
          tenantId: 'local',
          text: '我喜欢喝咖啡',
          normalizedKey: '我喜欢喝咖啡',
          kind: 'preference',
          source: 'user',
          confidence: 0.86,
          score: 0.88,
          status: 'pending',
          createdAt: now - 6000,
          updatedAt: now - 6000,
          lastSeenAt: now - 6000,
          seenCount: 2,
          origin: { excerpt: '我平时喜欢喝咖啡' },
          originFingerprints: ['fp-cand-2'],
          conflictsWith: [],
        },
        {
          id: 'cand-3',
          tenantId: 'local',
          text: '不稳定的旧候选',
          normalizedKey: '不稳定的旧候选',
          kind: 'fact',
          source: 'agent',
          confidence: 0.7,
          score: 0.7,
          status: 'rejected',
          statusReason: '手动拒绝：不够稳定',
          createdAt: now - 7000,
          updatedAt: now - 7000,
          lastSeenAt: now - 7000,
          seenCount: 1,
          origin: { excerpt: '不稳定的旧候选' },
          originFingerprints: ['fp-cand-3'],
          conflictsWith: [],
        },
      ]
    : [];
  let forgetQueue: ForgetFixture[] = options.governance
    ? [
        {
          id: 'forget-1',
          tenantId: 'local',
          factId: 'f3',
          factText: '过期的旧偏好',
          reason: 'expired',
          score: 1,
          status: 'pending',
          createdAt: now - 4000,
          updatedAt: now - 4000,
          reviewAt: now - 1000,
        },
        {
          id: 'forget-2',
          tenantId: 'local',
          factId: 'f1',
          factText: '实验记录默认结论先行',
          reason: 'stale',
          score: 0.62,
          status: 'pending',
          createdAt: now - 3000,
          updatedAt: now - 3000,
          reviewAt: now - 1000,
        },
      ]
    : [];
  let vaultKey = '';
  const embeddingConfig = {
    enabled: false,
    baseUrl: '',
    model: '',
    apiKeyEnv: 'EMBEDDING_API_KEY',
    apiKeyRef: '',
    timeoutMs: 30000,
    dimensions: 0,
    batchSize: 4,
    maxTokensPerMonth: 1000000,
    maxCostPerMonthUsd: 0,
    pricePerMillionTokens: 0,
  };
  const embeddingUsage = {
    period: '2026-12',
    tokens: 0,
    calls: 0,
    failures: 0,
    budgetDenied: 0,
    estimatedCostUsd: 0,
    updatedAt: now,
  };
  const candidateStats = () => ({
    total: candidates.length,
    pending: candidates.filter((item) => item.status === 'pending').length,
    promoted: candidates.filter((item) => item.status === 'promoted').length,
    rejected: candidates.filter((item) => item.status === 'rejected').length,
    duplicate: candidates.filter((item) => item.status === 'duplicate').length,
    expired: candidates.filter((item) => item.status === 'expired').length,
    conflicts: candidates.filter((item) => item.status === 'pending' && item.conflictsWith.length > 0).length,
  });
  const forgetStats = () => ({
    pending: forgetQueue.filter((item) => item.status === 'pending').length,
    kept: forgetQueue.filter((item) => item.status === 'kept').length,
    forgotten: forgetQueue.filter((item) => item.status === 'forgotten').length,
  });
  const forgetPayload = () => ({ items: forgetQueue, total: forgetQueue.length, stats: forgetStats() });
  const embeddingPayload = () => {
    const source = embeddingConfig.enabled && embeddingConfig.baseUrl && embeddingConfig.model ? 'settings' : 'none';
    const tokensLimit = embeddingConfig.maxTokensPerMonth;
    const costLimit = embeddingConfig.maxCostPerMonthUsd;
    const tokenPercent = tokensLimit > 0 ? (embeddingUsage.tokens / tokensLimit) * 100 : 0;
    const costPercent = costLimit > 0 ? (embeddingUsage.estimatedCostUsd / costLimit) * 100 : 0;
    const usedPercent = Math.round(Math.max(tokenPercent, costPercent) * 10) / 10;
    const exceeded =
      (tokensLimit > 0 && embeddingUsage.tokens >= tokensLimit) || (costLimit > 0 && embeddingUsage.estimatedCostUsd >= costLimit - 1e-9);
    const apiKeySource = embeddingConfig.apiKeyRef ? (vaultKey ? 'vault' : 'none') : 'none';
    const status =
      source === 'none'
        ? 'disabled'
        : embeddingConfig.apiKeyRef && !vaultKey
          ? 'unconfigured'
          : exceeded
            ? 'exceeded'
            : usedPercent >= 80
              ? 'near_limit'
              : 'ok';
    return {
      ...embeddingConfig,
      source,
      apiKeySource,
      status,
      usage: { ...embeddingUsage },
      budget: {
        tokensUsed: embeddingUsage.tokens,
        tokensLimit,
        tokensRemaining: tokensLimit > 0 ? Math.max(0, tokensLimit - embeddingUsage.tokens) : 0,
        costUsed: embeddingUsage.estimatedCostUsd,
        costLimit,
        costRemaining: costLimit > 0 ? Math.max(0, costLimit - embeddingUsage.estimatedCostUsd) : 0,
        usedPercent,
      },
    };
  };
  const governancePayload = () => ({
    candidates: { items: candidates, total: candidates.length, stats: candidateStats() },
    forget: forgetPayload(),
    embedding: embeddingPayload(),
    policy: { ...policy },
    totals: {
      pendingCandidates: candidateStats().pending,
      pendingForget: forgetStats().pending,
      conflicts: candidateStats().conflicts,
    },
  });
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
    if (path === '/api/memory/governance' && method === 'GET') return route.fulfill({ json: governancePayload() });
    if (path === '/api/memory/candidates' && method === 'GET') {
      const status = url.searchParams.get('status') ?? 'all';
      const listed = candidates.filter((item) => status === 'all' || item.status === status);
      return route.fulfill({ json: { candidates: listed, total: listed.length, stats: candidateStats() } });
    }
    if (path === '/api/memory/extract' && method === 'POST') {
      const lines = String(body.text ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const created: CandidateFixture[] = [];
      const skipped: { reason: string; excerpt?: string }[] = [];
      for (const line of lines) {
        if (line.length < 4) {
          skipped.push({ reason: 'too_short', excerpt: line });
          continue;
        }
        if (candidates.some((item) => item.text === line && item.status !== 'rejected')) {
          skipped.push({ reason: 'duplicate', excerpt: line });
          continue;
        }
        const ts = Date.now();
        const item: CandidateFixture = {
          id: `cand-new-${++candidateSeq}`,
          tenantId: 'local',
          text: line,
          normalizedKey: line,
          kind: line.includes('不要') ? 'constraint' : 'preference',
          source: 'user',
          confidence: 0.92,
          score: 0.94,
          status: 'pending',
          createdAt: ts,
          updatedAt: ts,
          lastSeenAt: ts,
          seenCount: 1,
          origin: { excerpt: line },
          originFingerprints: [`fp-new-${candidateSeq}`],
          conflictsWith: [],
        };
        candidates = [item, ...candidates];
        created.push(item);
      }
      const pending = candidates.filter((item) => item.status === 'pending');
      return route.fulfill({
        json: {
          created,
          updated: [],
          skipped,
          promoted: [],
          counts: {
            created: created.length,
            updated: 0,
            skipped: skipped.length,
            promoted: 0,
            conflicts: pending.filter((item) => item.conflictsWith.length > 0).length,
          },
          extraction: {
            mode: typeof body.mode === 'string' ? body.mode : 'auto',
            llmCandidates: 0,
            ruleCandidates: created.length,
            fallbackCandidates: 0,
          },
        },
      });
    }
    if (path === '/api/memory/candidates/analyze' && method === 'POST') {
      const pending = candidates.filter((item) => item.status === 'pending');
      return route.fulfill({
        json: { analyzed: pending.length, conflicts: pending.filter((item) => item.conflictsWith.length > 0).length, candidates: pending },
      });
    }
    const candidateAction = /^\/api\/memory\/candidates\/([^/]+)\/(promote|reject)$/.exec(path);
    if (candidateAction && method === 'POST') {
      const id = decodeURIComponent(candidateAction[1] ?? '');
      const action = candidateAction[2];
      const candidate = candidates.find((item) => item.id === id);
      if (!candidate) return route.fulfill({ status: 404, json: { error: '记忆候选不存在' } });
      if (candidate.status !== 'pending') return route.fulfill({ status: 409, json: { error: '该候选已处理，请刷新列表' } });
      const ts = Date.now();
      if (action === 'reject') {
        candidate.status = 'rejected';
        candidate.statusReason = typeof body.reason === 'string' && body.reason ? `手动拒绝：${body.reason}` : '手动拒绝';
        candidate.updatedAt = ts;
        return route.fulfill({ json: { candidate, stats: candidateStats() } });
      }
      const existing = facts.find((fact) => fact.text === candidate.text && !fact.revokedAt);
      if (existing) {
        candidate.status = 'duplicate';
        candidate.duplicateOf = existing.id;
        candidate.promotedFactId = existing.id;
        candidate.updatedAt = ts;
        return route.fulfill({ json: { outcome: 'duplicate', candidate, factId: existing.id, conflicts: [] } });
      }
      const createdFact: FactFixture = {
        id: `f-rank-${++factRank}`,
        text: candidate.text,
        ts,
        source: 'user',
        confidence: candidate.confidence,
        conflictsWith: [],
        pinned: false,
        tenantId: 'local',
      };
      const linked: CandidateFixture['conflictsWith'] = candidate.conflictsWith.map((item) => ({ ...item }));
      for (const conflict of candidate.conflictsWith) {
        const target = facts.find((fact) => fact.id === conflict.factId);
        if (!target) continue;
        createdFact.conflictsWith.push(target.id);
        target.conflictsWith = [...target.conflictsWith, createdFact.id];
        conflicts = [...conflicts, { id: `conf-live-${target.id}-${createdFact.id}`, aId: target.id, bId: createdFact.id }];
      }
      facts = [createdFact, ...facts];
      candidate.status = 'promoted';
      candidate.promotedFactId = createdFact.id;
      candidate.updatedAt = ts;
      return route.fulfill({ json: { outcome: 'promoted', candidate, factId: createdFact.id, conflicts: linked } });
    }
    if (path === '/api/memory/forget-queue' && method === 'GET') return route.fulfill({ json: forgetPayload() });
    if (path === '/api/memory/forget-queue/scan' && method === 'POST') {
      const staleDays = typeof body.staleDays === 'number' ? body.staleDays : policy.staleDays;
      const lowConfidence = typeof body.lowConfidence === 'number' ? body.lowConfidence : policy.lowConfidence;
      const includeExpired = body.includeExpired !== false;
      let created = 0;
      let updated = 0;
      const ts = Date.now();
      for (const fact of facts) {
        if (fact.pinned) continue;
        let reason: ForgetFixture['reason'] | undefined;
        let score = 0;
        if (fact.expiresAt !== undefined && fact.expiresAt <= ts) {
          if (includeExpired) {
            reason = 'expired';
            score = 1;
          }
        } else if (!fact.revokedAt) {
          if (fact.confidence < lowConfidence) {
            reason = 'low_confidence';
            score = 0.7;
          } else if ((ts - fact.ts) / 86_400_000 >= staleDays) {
            reason = 'stale';
            score = 0.5;
          }
        }
        if (!reason) continue;
        const existing = forgetQueue.find((item) => item.factId === fact.id);
        if (existing) {
          if (existing.status === 'pending') {
            existing.reason = reason;
            existing.score = score;
            existing.factText = fact.text;
            existing.updatedAt = ts;
            updated += 1;
          } else if (existing.status === 'kept' && existing.reviewAt > ts) {
          } else if (existing.status === 'forgotten' && fact.revokedAt) {
          } else {
            existing.status = 'pending';
            existing.reason = reason;
            existing.score = score;
            existing.factText = fact.text;
            existing.updatedAt = ts;
            existing.reviewAt = ts;
            delete existing.keptAt;
            delete existing.forgottenAt;
            updated += 1;
          }
        } else {
          forgetQueue = [
            {
              id: `forget-new-${++forgetSeq}`,
              tenantId: 'local',
              factId: fact.id,
              factText: fact.text,
              reason,
              score,
              status: 'pending',
              createdAt: ts,
              updatedAt: ts,
              reviewAt: ts,
            },
            ...forgetQueue,
          ];
          created += 1;
        }
      }
      return route.fulfill({ json: { ...forgetPayload(), created, updated } });
    }
    const forgetAction = /^\/api\/memory\/forget-queue\/([^/]+)\/(keep|forget)$/.exec(path);
    if (forgetAction && method === 'POST') {
      const id = decodeURIComponent(forgetAction[1] ?? '');
      const action = forgetAction[2];
      const item = forgetQueue.find((entry) => entry.id === id);
      if (!item) return route.fulfill({ status: 404, json: { error: '遗忘队列项不存在' } });
      if (item.status !== 'pending') return route.fulfill({ status: 409, json: { error: '该项已处理，请刷新队列' } });
      const ts = Date.now();
      if (action === 'keep') {
        const snoozeDays = typeof body.snoozeDays === 'number' ? body.snoozeDays : 30;
        item.status = 'kept';
        item.keptAt = ts;
        item.updatedAt = ts;
        item.reviewAt = ts + snoozeDays * 86_400_000;
        return route.fulfill({ json: { item, queue: forgetPayload() } });
      }
      const fact = facts.find((entry) => entry.id === item.factId);
      if (!fact) return route.fulfill({ status: 404, json: { error: '对应长期记忆不存在' } });
      item.status = 'forgotten';
      item.forgottenAt = ts;
      item.updatedAt = ts;
      fact.revokedAt = ts;
      for (const entry of facts) entry.conflictsWith = entry.conflictsWith.filter((other) => other !== fact.id);
      conflicts = conflicts.filter((entry) => entry.aId !== fact.id && entry.bId !== fact.id);
      return route.fulfill({ json: { item, fact: view(fact), queue: forgetPayload(), stats: stats() } });
    }
    if (path === '/api/memory/governance/policy' && method === 'PATCH') {
      if (typeof body.autoExtract === 'boolean') policy.autoExtract = body.autoExtract;
      if (typeof body.autoPromote === 'boolean') policy.autoPromote = body.autoPromote;
      if (typeof body.extractMode === 'string') policy.extractMode = body.extractMode;
      for (const key of [
        'promoteThreshold',
        'dedupeThreshold',
        'conflictThreshold',
        'lowConfidence',
        'staleDays',
        'candidateTtlDays',
      ] as const) {
        if (typeof body[key] === 'number') policy[key] = body[key];
      }
      return route.fulfill({ json: { policy: { ...policy } } });
    }
    if (path === '/api/memory/embedding' && method === 'GET') return route.fulfill({ json: embeddingPayload() });
    if (path === '/api/memory/embedding' && method === 'PATCH') {
      if (typeof body.enabled === 'boolean') embeddingConfig.enabled = body.enabled;
      if (typeof body.baseUrl === 'string') embeddingConfig.baseUrl = body.baseUrl;
      if (typeof body.model === 'string') embeddingConfig.model = body.model;
      if (typeof body.apiKeyEnv === 'string') embeddingConfig.apiKeyEnv = body.apiKeyEnv;
      if (body.clearApiKey === true) {
        vaultKey = '';
        embeddingConfig.apiKeyRef = '';
      } else if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
        vaultKey = body.apiKey.trim();
        embeddingConfig.apiKeyRef = 'memory.embedding.apiKey';
      }
      for (const key of [
        'timeoutMs',
        'dimensions',
        'batchSize',
        'maxTokensPerMonth',
        'maxCostPerMonthUsd',
        'pricePerMillionTokens',
      ] as const) {
        if (typeof body[key] === 'number') embeddingConfig[key] = body[key];
      }
      return route.fulfill({ json: embeddingPayload() });
    }
    if (path === '/api/memory/extract/benchmark' && method === 'POST') {
      const mode = body.mode === 'llm' ? 'llm' : 'rule';
      const perfect = mode === 'llm';
      return route.fulfill({
        json: {
          mode,
          cases: 15,
          expected: 12,
          truePositives: perfect ? 12 : 10,
          falsePositives: 0,
          falseNegatives: perfect ? 0 : 2,
          precision: 1,
          recall: perfect ? 1 : 0.833,
          f1: perfect ? 1 : 0.909,
          noiseRejection: 1,
          quoteAnchoring: 1,
          fallbacks: 0,
          failedCases: perfect
            ? []
            : [{ caseId: 'english-preference', expected: 2, matched: 0, unexpected: [], passed: false, fallback: false }],
        },
      });
    }
    if (path === '/api/memory/embedding/test' && method === 'POST') {
      if (typeof body.baseUrl !== 'string' || !body.baseUrl || typeof body.model !== 'string' || !body.model) {
        return route.fulfill({ json: { ok: false, latencyMs: 1, model: String(body.model ?? ''), error: '缺少服务地址或模型名' } });
      }
      if (!body.baseUrl.startsWith('http://') && !body.baseUrl.startsWith('https://')) {
        return route.fulfill({ json: { ok: false, latencyMs: 1, model: body.model, error: 'Embedding 服务地址只支持 http 或 https' } });
      }
      return route.fulfill({ json: { ok: true, latencyMs: 12, dimensions: 768, model: body.model } });
    }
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

test('记忆治理：策略保存、候选抽取/分析/晋升/拒绝与冲突互链', async ({ page }) => {
  const { mutations } = await setupMemoryPage(page, { governance: true });
  await openMemory(page);

  const governance = page.getByTestId('memory-governance-card');
  await expect(governance).toBeVisible();
  const summary = page.getByTestId('memory-governance-summary');
  await expect(summary).toContainText('条 · 待审候选');
  await expect(summary).toContainText('未启用');

  const autoPromote = page.getByRole('switch', { name: '自动晋升' });
  await expect(autoPromote).not.toBeChecked();
  await autoPromote.click();
  await expect(autoPromote).toBeChecked();
  await page.getByLabel('自动晋升阈值（0–1）').fill('0.9');
  await governance.getByRole('button', { name: '保存治理策略' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '记忆治理策略已保存' })).toBeVisible();
  await expect
    .poll(() => mutations.find((item) => item.path === '/api/memory/governance/policy')?.body)
    .toMatchObject({ autoPromote: true, promoteThreshold: 0.9 });

  const candidatesCard = page.getByTestId('memory-candidates-card');
  const cand1 = page.getByTestId('memory-candidate-cand-1');
  await expect(cand1).toContainText('记住：周报默认周五下午发送');
  await expect(cand1).toContainText('待确认语义冲突');
  await expect(cand1).toContainText('实验记录默认结论先行');
  await expect(cand1).toContainText('否定矛盾');
  await expect(page.getByTestId('memory-candidate-cand-3')).toHaveCount(0);

  await candidatesCard.getByRole('button', { name: '从文本抽取' }).click();
  const extractForm = page.getByTestId('memory-extract-form');
  await extractForm.getByLabel('待抽取文本（每行一条用户消息）').fill('记住：以后周报都用英文模板');
  await extractForm.getByRole('button', { name: '抽取候选' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '抽取完成：新增 1 条' })).toBeVisible();
  await expect(extractForm).toHaveCount(0);
  await expect(page.getByTestId('memory-candidate-cand-new-1')).toContainText('以后周报都用英文模板');

  await candidatesCard.getByRole('button', { name: '分析冲突' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已分析 3 条待审候选，1 条存在语义冲突' })).toBeVisible();

  const newRow = page.getByTestId('memory-candidate-cand-new-1');
  await newRow.getByRole('button', { name: '晋升', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已晋升为长期记忆' })).toBeVisible();
  await expect(page.getByTestId('memory-candidate-cand-new-1')).toHaveCount(0);
  await expect(page.getByTestId('memory-facts-card')).toContainText('以后周报都用英文模板');

  await page.getByTestId('memory-candidate-cand-1').getByRole('button', { name: '晋升', exact: true }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已晋升为长期记忆，并标记 1 处潜在冲突' })).toBeVisible();
  await expect(page.getByTestId('memory-candidate-cand-1')).toHaveCount(0);
  const conflictsCard = page.getByTestId('memory-conflicts-card');
  await expect(conflictsCard).toContainText('待解决的记忆冲突 · 1 组');
  await expect(conflictsCard).toContainText('记住：周报默认周五下午发送');

  await page.getByTestId('memory-candidate-cand-2').getByRole('button', { name: '拒绝', exact: true }).click();
  await page.getByLabel('拒绝原因（可选）').fill('重复偏好');
  await page.getByRole('button', { name: '确认拒绝' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已拒绝该候选记忆' })).toBeVisible();
  await expect(page.getByTestId('memory-candidate-cand-2')).toHaveCount(0);
  await page.getByRole('combobox', { name: '候选状态筛选' }).click();
  await page.getByRole('option', { name: '已拒绝' }).click();
  const rejected = page.getByTestId('memory-candidate-cand-2');
  await expect(rejected).toBeVisible();
  await expect(rejected).toContainText('手动拒绝：重复偏好');

  expect(mutations.find((item) => item.path === '/api/memory/extract')?.body).toMatchObject({
    text: '记住：以后周报都用英文模板',
    autoPromote: false,
  });
  expect(mutations.some((item) => item.path === '/api/memory/candidates/cand-new-1/promote')).toBe(true);
  expect(mutations.some((item) => item.path === '/api/memory/candidates/cand-1/promote')).toBe(true);
  expect(mutations.find((item) => item.path === '/api/memory/candidates/cand-2/reject')?.body).toMatchObject({ reason: '重复偏好' });
});

test('记忆治理：遗忘队列保留/遗忘、本地 Embedding 配置校验与连接测试', async ({ page }) => {
  const { mutations } = await setupMemoryPage(page, { governance: true });
  await openMemory(page);

  const forgetCard = page.getByTestId('memory-forget-card');
  await expect(forgetCard).toContainText('2 项待确认');
  const expired = page.getByTestId('memory-forget-forget-1');
  await expect(expired).toContainText('过期的旧偏好');
  await expect(expired).toContainText('已过期');
  await forgetCard.getByLabel('陈旧天数（1–3650）').fill('0');
  await forgetCard.getByRole('button', { name: '扫描可遗忘项' }).click();
  await expect(forgetCard.getByRole('alert')).toContainText('陈旧天数需为 1 到 3650 的整数');
  await forgetCard.getByLabel('陈旧天数（1–3650）').fill('30');
  await forgetCard.getByRole('button', { name: '扫描可遗忘项' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '扫描完成：新增 0 项，更新 1 项' })).toBeVisible();

  await page.getByTestId('memory-forget-forget-1').getByRole('button', { name: '保留 30 天' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已保留该记忆，30 天后再次复审' })).toBeVisible();
  await expect(page.getByTestId('memory-forget-forget-1')).toHaveCount(0);
  await forgetCard.getByRole('combobox', { name: '遗忘队列筛选' }).click();
  await page.getByRole('option', { name: '全部' }).click();
  await expect(page.getByTestId('memory-forget-forget-1')).toContainText('已保留');

  const stale = page.getByTestId('memory-forget-forget-2');
  await expect(stale).toContainText('实验记录默认结论先行');
  await stale.getByRole('button', { name: '遗忘并撤回' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已遗忘并撤回该记忆，可在长期记忆列表中恢复' })).toBeVisible();
  await expect(page.getByTestId('memory-forget-forget-2')).toHaveAttribute('data-status', 'forgotten');
  await expect(page.getByTestId('memory-fact-f1')).toHaveAttribute('data-status', 'revoked');

  const embeddingCard = page.getByTestId('memory-embedding-card');
  await expect(embeddingCard).toBeVisible();
  const status = page.getByTestId('memory-embedding-status');
  await expect(status).toContainText('未启用');
  await expect(status).toContainText('来源：未配置');

  await embeddingCard.getByRole('switch', { name: '启用本地 Embedding' }).click();
  await embeddingCard.getByRole('button', { name: '保存 Embedding 配置' }).click();
  await expect(embeddingCard.getByRole('alert')).toContainText('启用前需要填写 Embedding 服务地址与模型名');
  await embeddingCard.getByLabel('Base URL（OpenAI 兼容 /embeddings 根地址）').fill('ftp://127.0.0.1:11434');
  await embeddingCard.getByRole('button', { name: '测试连接' }).click();
  await expect(embeddingCard.getByRole('alert')).toContainText('Embedding 服务地址只支持 http 或 https');
  await embeddingCard.getByLabel('Base URL（OpenAI 兼容 /embeddings 根地址）').fill('http://127.0.0.1:11434/v1/');
  await embeddingCard.getByLabel('Embedding 模型名').fill('nomic-embed-text');
  await embeddingCard.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByTestId('memory-embedding-test-result')).toContainText('连接成功：nomic-embed-text · 768 维 · 12 ms');
  await embeddingCard.getByRole('button', { name: '保存 Embedding 配置' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '本地 Embedding 配置已保存' })).toBeVisible();
  await expect(status).toContainText('正常');
  await expect(status).toContainText('来源：本页设置');
  await expect(page.getByTestId('memory-embedding-test-result')).toHaveCount(0);

  expect(mutations.find((item) => item.path === '/api/memory/forget-queue/scan')?.body).toMatchObject({
    staleDays: 30,
    includeExpired: true,
  });
  expect(mutations.find((item) => item.path === '/api/memory/forget-queue/forget-1/keep')?.body).toMatchObject({ snoozeDays: 30 });
  expect(mutations.some((item) => item.path === '/api/memory/forget-queue/forget-2/forget')).toBe(true);
  expect(mutations.find((item) => item.path === '/api/memory/embedding' && item.method === 'PATCH')?.body).toMatchObject({
    enabled: true,
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'nomic-embed-text',
  });
});

test('记忆治理 Wave 5.9：抽取模式、LLM 证据徽标、质量评测与 Embedding 保管库密钥一次性提交/清除', async ({ page }) => {
  const { mutations } = await setupMemoryPage(page, { governance: true });
  await openMemory(page);

  const policyCard = page.getByTestId('memory-governance-card');
  await policyCard.getByLabel('抽取模式').selectOption('llm');
  await policyCard.getByRole('button', { name: '保存治理策略' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '记忆治理策略已保存' })).toBeVisible();
  expect(mutations.find((item) => item.path === '/api/memory/governance/policy' && item.method === 'PATCH')?.body).toMatchObject({
    extractMode: 'llm',
  });

  const candidate = page.getByTestId('memory-candidate-cand-1');
  await expect(candidate).toContainText('LLM 抽取');
  await expect(candidate).toContainText('证据原句：「记住：周报默认周五下午发送」');

  const quality = page.getByTestId('memory-quality-card');
  await quality.getByRole('button', { name: '运行规则基线' }).click();
  const report = page.getByTestId('memory-benchmark-report');
  await expect(report).toContainText('91%');
  await expect(report).toContainText('噪声拒绝率');
  await expect(report).toContainText('english-preference');
  await quality.getByRole('button', { name: '运行 LLM 评测' }).click();
  await expect(report).toContainText('全部用例通过');
  expect(mutations.filter((item) => item.path === '/api/memory/extract/benchmark').map((item) => item.body?.mode)).toEqual(['rule', 'llm']);

  const embeddingCard = page.getByTestId('memory-embedding-card');
  await embeddingCard.getByLabel('Base URL（OpenAI 兼容 /embeddings 根地址）').fill('http://127.0.0.1:11434/v1');
  await embeddingCard.getByLabel('Embedding 模型名').fill('nomic-embed-text');
  const keyInput = embeddingCard.getByLabel(/^API Key（写入本机加密保管库/);
  await keyInput.fill('sk-e2e-vault-secret');
  await embeddingCard.getByRole('button', { name: '保存 Embedding 配置' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '本地 Embedding 配置已保存' })).toBeVisible();
  await expect(keyInput).toHaveValue('');
  await expect(page.getByTestId('memory-embedding-status')).toContainText('密钥：本机加密保管库');
  await expect(page.getByTestId('memory-embedding-key-ref')).toContainText('memory.embedding.apiKey');
  expect(mutations.find((item) => item.path === '/api/memory/embedding' && item.method === 'PATCH')?.body).toMatchObject({
    apiKey: 'sk-e2e-vault-secret',
  });
  await embeddingCard.getByRole('button', { name: '清除保管库密钥' }).click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已清除保管库中的 Embedding 密钥' })).toBeVisible();
  await expect(embeddingCard.getByRole('button', { name: '清除保管库密钥' })).toHaveCount(0);
  await expect(page.getByTestId('memory-embedding-status')).toContainText('密钥：未配置');
  expect(
    mutations.some((item) => item.path === '/api/memory/embedding' && item.method === 'PATCH' && item.body?.clearApiKey === true),
  ).toBe(true);
});
