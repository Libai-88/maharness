/**
 * 浏览器证据工具：网络拦截 mock（route.fulfill / route.abort）、trace 录制与视频保存。
 * 对标 Playwright route mock / Tracing / recordVideo 与 Playwright MCP 的网络拦截思路。
 * 证据文件统一落盘到 <dataDir>/browser-evidence/<session>/，工具返回值只暴露相对路径与大小。
 */
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import type { BrowserDeps } from './index';
import type { BrowserMockRule } from './mock-types';
import { attachPageObservers, type BrowserSession } from './page';

const MAX_MOCK_RULES = 50;
const MAX_MOCK_DELAY_MS = 5_000;
const MAX_MOCK_BODY = 512 * 1024;
const MAX_MOCK_HEADERS = 20;

function safeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'default';
}

function evidenceDir(deps: BrowserDeps, tctx: ToolContext): { abs: string; rel: string } {
  const rel = `browser-evidence/${safeSegment(deps.sessionKey(tctx))}`;
  return { abs: join(deps.dataDir, rel), rel };
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function ruleMatches(rule: BrowserMockRule, url: string, method: string): boolean {
  if (!rule.enabled) return false;
  if (rule.method && rule.method.toUpperCase() !== method.toUpperCase()) return false;
  const pattern = rule.urlPattern;
  if (pattern.includes('*')) return globToRegExp(pattern).test(url);
  if (/^https?:\/\//i.test(pattern)) return url === pattern || url.startsWith(`${pattern}?`);
  return url.includes(pattern);
}

async function installMockRoute(session: BrowserSession): Promise<void> {
  if (session.mockInstalled) return;
  session.mockInstalled = true;
  await session.context.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();
    if (!/^https?:/i.test(url)) return route.fallback();
    const rule = (session.mockRules ?? []).find((item) => ruleMatches(item, url, request.method()));
    if (!rule) return route.fallback();
    rule.hits = (rule.hits ?? 0) + 1;
    if (rule.abort) return route.abort(rule.abort);
    if (rule.delayMs) await new Promise((resolve) => setTimeout(resolve, rule.delayMs));
    return route.fulfill({
      status: rule.status ?? 200,
      ...(rule.contentType ? { contentType: rule.contentType } : {}),
      ...(rule.headers ? { headers: rule.headers } : {}),
      body: rule.body ?? '',
    });
  });
}

function cleanHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>)
    .filter(([key, value]) => /^[a-z0-9-]{1,64}$/i.test(key) && typeof value === 'string' && !/[\r\n]/.test(value))
    .slice(0, MAX_MOCK_HEADERS);
  return entries.length ? Object.fromEntries(entries as [string, string][]) : undefined;
}

type MockArgs = {
  action?: string;
  id?: string;
  urlPattern?: string;
  method?: string;
  status?: number;
  contentType?: string;
  body?: string;
  headers?: Record<string, string>;
  delayMs?: number;
  abort?: 'aborted' | 'failed' | 'timedout';
  enabled?: boolean;
};

function parseMockStatus(value: unknown): number | undefined {
  if (value === undefined) return 200;
  const status = Math.floor(Number(value));
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

function parseMockDelay(value: unknown): number {
  if (value === undefined) return 0;
  return Math.max(0, Math.min(MAX_MOCK_DELAY_MS, Math.floor(Number(value) || 0)));
}

function optionalMockFields(args: MockArgs, headers: Record<string, string> | undefined): Partial<BrowserMockRule> {
  const out: Partial<BrowserMockRule> = {};
  const method = String(args.method ?? '')
    .trim()
    .toUpperCase();
  if (method) out.method = method;
  const contentType = String(args.contentType ?? '').trim();
  if (contentType) out.contentType = contentType;
  const delayMs = parseMockDelay(args.delayMs);
  if (delayMs > 0) out.delayMs = delayMs;
  if (args.abort) out.abort = args.abort;
  if (headers) out.headers = headers;
  return out;
}

function buildMockRule(session: BrowserSession, args: MockArgs): { rule?: BrowserMockRule; error?: string } {
  const urlPattern = String(args.urlPattern ?? '').trim();
  if (!urlPattern) return { error: 'urlPattern 必填（支持 glob，如 **/api/users* 或子串 api/users）' };
  if (urlPattern.length > 2_000 || /[\r\n]/.test(urlPattern)) return { error: 'urlPattern 非法' };
  const body = args.body === undefined ? '' : String(args.body);
  if (body.length > MAX_MOCK_BODY) return { error: `body 超过上限（${MAX_MOCK_BODY} 字节）` };
  const status = parseMockStatus(args.status);
  if (status === undefined) return { error: 'status 必须在 100-599 之间' };
  const seq = (session.mockSeq ?? 0) + 1;
  session.mockSeq = seq;
  const rule: BrowserMockRule = {
    id: String(args.id ?? '').trim() || `mock-${seq}`,
    urlPattern,
    enabled: args.enabled !== false,
    status,
    body,
    ...optionalMockFields(args, cleanHeaders(args.headers)),
  };
  return { rule };
}

function publicRule(rule: BrowserMockRule) {
  return {
    id: rule.id,
    urlPattern: rule.urlPattern,
    ...(rule.method ? { method: rule.method } : {}),
    status: rule.status ?? 200,
    ...(rule.contentType ? { contentType: rule.contentType } : {}),
    bodyBytes: (rule.body ?? '').length,
    ...(rule.headers ? { headers: Object.keys(rule.headers) } : {}),
    ...(rule.delayMs ? { delayMs: rule.delayMs } : {}),
    ...(rule.abort ? { abort: rule.abort } : {}),
    enabled: rule.enabled,
    hits: rule.hits ?? 0,
  };
}

async function runNetworkMock(args: MockArgs, tctx: ToolContext, deps: BrowserDeps) {
  const session = deps.sessions.get(deps.sessionKey(tctx));
  if (!session) return { ok: false as const, error: '浏览器未打开，请先 browser_open' };
  const action = String(args.action ?? 'list');
  if (!session.mockRules) session.mockRules = [];
  const rules = session.mockRules;
  if (action === 'list') {
    return {
      ok: true as const,
      data: { action, count: rules.length, hits: rules.reduce((sum, r) => sum + (r.hits ?? 0), 0), rules: rules.map(publicRule) },
    };
  }
  if (action === 'clear') {
    const cleared = rules.length;
    session.mockRules = [];
    session.mockSeq = 0;
    return { ok: true as const, data: { action, cleared, count: 0, rules: [] } };
  }
  if (action === 'remove') {
    const id = String(args.id ?? '').trim();
    if (!id) return { ok: false as const, error: 'remove 需要 id' };
    const before = rules.length;
    session.mockRules = rules.filter((rule) => rule.id !== id);
    return { ok: true as const, data: { action, removed: before - session.mockRules.length, count: session.mockRules.length } };
  }
  if (action !== 'add') return { ok: false as const, error: `不支持的 action: ${action}` };
  if (rules.length >= MAX_MOCK_RULES) return { ok: false as const, error: `mock 规则已达上限（${MAX_MOCK_RULES}）` };
  const built = buildMockRule(session, args);
  if (!built.rule) return { ok: false as const, error: built.error ?? '规则非法' };
  if (rules.some((rule) => rule.id === built.rule!.id)) return { ok: false as const, error: `规则 id 已存在: ${built.rule.id}` };
  await installMockRoute(session);
  rules.push(built.rule);
  return { ok: true as const, data: { action, rule: publicRule(built.rule), count: rules.length } };
}

async function runTrace(args: { action?: string }, tctx: ToolContext, deps: BrowserDeps) {
  const session = deps.sessions.get(deps.sessionKey(tctx));
  if (!session) return { ok: false as const, error: '浏览器未打开，请先 browser_open' };
  const action = String(args.action ?? 'status');
  if (action === 'status') {
    return {
      ok: true as const,
      data: {
        action,
        active: session.traceActive === true,
        ...(session.traceStartedAt ? { startedAt: session.traceStartedAt, elapsedMs: Date.now() - session.traceStartedAt } : {}),
      },
    };
  }
  if (action === 'start') {
    if (session.traceActive) return { ok: false as const, error: '已有进行中的 trace 录制，请先 stop' };
    await session.context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    session.traceActive = true;
    session.traceStartedAt = Date.now();
    return { ok: true as const, data: { action, active: true, startedAt: session.traceStartedAt } };
  }
  if (action !== 'stop') return { ok: false as const, error: `不支持的 action: ${action}` };
  if (!session.traceActive) return { ok: false as const, error: '当前没有进行中的 trace 录制' };
  const dir = evidenceDir(deps, tctx);
  mkdirSync(dir.abs, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const path = join(dir.abs, `trace-${ts}.zip`);
  await session.context.tracing.stop({ path });
  const durationMs = session.traceStartedAt ? Date.now() - session.traceStartedAt : 0;
  session.traceActive = false;
  session.traceStartedAt = undefined;
  return {
    ok: true as const,
    data: { action, active: false, path: `${dir.rel}/trace-${ts}.zip`, sizeBytes: statSync(path).size, durationMs },
  };
}

async function runVideo(args: { action?: string }, tctx: ToolContext, deps: BrowserDeps) {
  const session = deps.sessions.get(deps.sessionKey(tctx));
  if (!session) return { ok: false as const, error: '浏览器未打开，请先 browser_open' };
  const action = String(args.action ?? 'status');
  if (action === 'status') {
    const recording = !!session.videoDir && session.page.video() !== null;
    return { ok: true as const, data: { action, recording, ...(session.videoDir ? { videoDir: evidenceDir(deps, tctx).rel } : {}) } };
  }
  if (action !== 'save') return { ok: false as const, error: `不支持的 action: ${action}` };
  if (!session.videoDir)
    return { ok: false as const, error: '当前会话未启用视频录制：在 config.json 设置 browser.recordVideo=true 并重新打开浏览器' };
  const video = session.page.video();
  if (!video) return { ok: false as const, error: '当前页面没有可保存的视频' };
  await session.page.close().catch(() => undefined);
  const dir = evidenceDir(deps, tctx);
  mkdirSync(dir.abs, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const path = join(dir.abs, `video-${ts}.webm`);
  await video.saveAs(path);
  const next = await session.context.newPage();
  attachPageObservers(next, session.network, session.console, session.dialogs, () => session.dialogPolicy);
  session.page = next;
  return {
    ok: true as const,
    data: { action, path: `${dir.rel}/video-${ts}.webm`, sizeBytes: statSync(path).size, reopenedPage: true },
  };
}

function registerNetworkMockTool(ctx: PluginContext, deps: BrowserDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['network'],
      name: 'browser_network_mock',
      risk: 'low',
      costHint: 'low',
      timeoutMs: 30_000,
      sideEffect: 'write',
      output: '{action, count, hits, rules: [{id, urlPattern, method?, status, contentType?, abort?, enabled, hits}]}',
      outputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string' },
          count: { type: 'integer' },
          hits: { type: 'integer' },
          rules: { type: 'array' },
          removed: { type: 'integer' },
          cleared: { type: 'integer' },
        },
      },
      limits: `最多 ${MAX_MOCK_RULES} 条规则；body ≤${MAX_MOCK_BODY} 字节；delayMs ≤${MAX_MOCK_DELAY_MS}；未命中规则的请求原样放行`,
      description:
        '管理浏览器网络拦截 mock（对齐 Playwright route.fulfill/abort）：add 新增规则（urlPattern 支持 glob 如 **/api/users* 或子串、method、status、contentType、body、headers、delayMs、abort），list 查看规则与命中数，remove/clear 移除。用于离线复现接口异常、验证前端降级与错误态。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'remove', 'clear'], description: '操作类型' },
          id: { type: 'string', description: '规则 id（remove 必填；add 缺省自动生成）' },
          urlPattern: { type: 'string', description: 'URL glob 或子串，如 **/api/users*' },
          method: { type: 'string', description: '限定 HTTP 方法，如 GET/POST' },
          status: { type: 'integer', minimum: 100, maximum: 599, description: '响应状态码，默认 200' },
          contentType: { type: 'string', description: '响应 Content-Type，如 application/json' },
          body: { type: 'string', description: '响应正文' },
          headers: { type: 'object', description: '附加响应头键值对' },
          delayMs: { type: 'integer', minimum: 0, maximum: 5000, description: '响应前延迟毫秒数' },
          abort: { type: 'string', enum: ['aborted', 'failed', 'timedout'], description: '中断请求而不是返回响应' },
          enabled: { type: 'boolean', description: '规则是否启用，默认 true' },
        },
        required: ['action'],
      },
      handler: (args: MockArgs, tctx: ToolContext) => runNetworkMock(args, tctx, deps),
    },
  });
}

function registerTraceTool(ctx: PluginContext, deps: BrowserDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['network'],
      name: 'browser_trace',
      risk: 'low',
      costHint: 'medium',
      timeoutMs: 120_000,
      sideEffect: 'write',
      output: '{action, active, path?, sizeBytes?, durationMs?, startedAt?}',
      outputSchema: {
        type: 'object',
        required: ['action', 'active'],
        properties: {
          action: { type: 'string' },
          active: { type: 'boolean' },
          path: { type: 'string' },
          sizeBytes: { type: 'integer' },
          durationMs: { type: 'integer' },
        },
      },
      limits: 'trace 含截图/快照/源码，落盘在数据目录 browser-evidence/ 下；同一时刻只允许一个进行中的录制',
      description:
        '录制 Playwright trace（截图/快照/源码）用于排查与回放：start 开始，stop 落盘为 .zip 并返回相对路径与大小，status 查看状态。可用 Playwright Trace Viewer 打开分析。',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['start', 'stop', 'status'] } },
        required: ['action'],
      },
      handler: (args: { action?: string }, tctx: ToolContext) => runTrace(args, tctx, deps),
    },
  });
}

function registerVideoTool(ctx: PluginContext, deps: BrowserDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['network'],
      name: 'browser_video',
      risk: 'low',
      costHint: 'medium',
      timeoutMs: 120_000,
      sideEffect: 'write',
      output: '{action, recording, path?, sizeBytes?, reopenedPage?}',
      outputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string' },
          recording: { type: 'boolean' },
          path: { type: 'string' },
          sizeBytes: { type: 'integer' },
          reopenedPage: { type: 'boolean' },
        },
      },
      limits: '需在 config.json 设置 browser.recordVideo=true 后新开会话；save 会关闭当前页以封口视频并在同会话重开空白页',
      description:
        '浏览器会话视频证据：status 查看是否开启录制，save 把当前录制保存为 webm（保存后自动重开空白页继续会话）。适合把一段操作复现留存为可播放证据。',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['status', 'save'] } },
        required: ['action'],
      },
      handler: (args: { action?: string }, tctx: ToolContext) => runVideo(args, tctx, deps),
    },
  });
}

export function registerBrowserEvidence(ctx: PluginContext, deps: BrowserDeps): void {
  registerNetworkMockTool(ctx, deps);
  registerTraceTool(ctx, deps);
  registerVideoTool(ctx, deps);
}
