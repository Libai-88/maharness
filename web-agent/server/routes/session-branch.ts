/**
 * server/routes/session-branch.ts —— 会话分叉与导出（本地 Agent Harness）。
 *
 * 分叉只复制本租户会话的可见对话（不含 system 注入）；工具调用/回填行一起保留，
 * 方便工作台折叠还原，但清理 traceId/token/cost 避免把旧运行的账与关联带进新会话。
 */
import type { Express, Response } from 'express';
import type { Message, Session } from '../../kernel/types';
import { isHiddenMessage } from '../db';
import { createStoreZip, extractImageAssets, imageMarkdownLines } from '../session-archive';
import { registerSessionLineageRoutes } from './session-lineage';
import { sessionQuotaError } from './session-workspace';
import { tenantIdOf, type RouteDeps } from './shared';

const MAX_TITLE = 120;

function nonSystemMessages(store: RouteDeps['store'], sessionId: string): Message[] {
  return store.listMessages(sessionId).filter((message) => message.role !== 'system');
}

function forkTitle(source: Session, raw: unknown): string {
  const requested = typeof raw === 'string' ? raw.trim().slice(0, MAX_TITLE) : '';
  if (requested) return requested;
  const base = source.title?.trim() || '新会话';
  return `${base} · 分支`.slice(0, MAX_TITLE);
}

type ForkBoundary = 'through' | 'before';

function parseBoundary(raw: unknown): ForkBoundary {
  if (raw === undefined || raw === null || raw === '') return 'through';
  if (raw === 'through' || raw === 'before') return raw;
  throw new Error('分叉边界仅支持 through / before');
}

function sliceForFork(messages: Message[], rawMessageId: unknown, rawBoundary: unknown): Message[] {
  const boundary = parseBoundary(rawBoundary);
  if (rawMessageId === undefined || rawMessageId === null || rawMessageId === '') {
    if (boundary === 'before') throw new Error('before 边界必须指定消息 id');
    return messages;
  }
  if (typeof rawMessageId !== 'string') throw new Error('消息 id 非法');
  const index = messages.findIndex((message) => message.id === rawMessageId);
  if (index < 0) throw new Error('指定消息不存在或不可见');
  if (isHiddenMessage(messages[index].role, messages[index].content)) throw new Error('只能从用户或助手消息分叉');
  return messages.slice(0, boundary === 'before' ? index : index + 1);
}

function cloneMessage(message: Message): Omit<Message, 'id' | 'createdAt' | 'sessionId'> {
  return {
    role: message.role,
    content: message.content,
    ...(message.reasoning ? { reasoning: message.reasoning } : {}),
    ...(message.toolCalls?.length ? { toolCalls: message.toolCalls } : {}),
    ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
    ...(message.taskVerification ? { taskVerification: message.taskVerification } : {}),
    ...(message.view !== undefined ? { view: message.view } : {}),
    ...(message.images?.length ? { images: message.images } : {}),
  };
}

type ForkResult = { ok: true; session: Session; messageCount: number } | { ok: false; status: 400 | 429; error: string };

function persistForkContent(
  deps: RouteDeps,
  created: Session,
  source: Session,
  tenantId: string,
  slice: Message[],
  body: Record<string, unknown>,
) {
  const title = forkTitle(source, body.title);
  deps.store.updateSession(created.id, {
    title,
    mode: source.mode,
    ...(source.role !== undefined ? { role: source.role } : {}),
  });
  deps.store.replaceSessionMessages(created.id, slice.map(cloneMessage));
  const anchorId = typeof body.messageId === 'string' ? body.messageId : slice[slice.length - 1]?.id;
  const lineage = {
    parentSessionId: source.id,
    branchRootId: source.branchRootId ?? source.id,
    ...(anchorId ? { forkMessageId: anchorId } : {}),
    forkIndex: slice.length,
  };
  deps.store.setSessionLineage?.(created.id, lineage);
  deps.store.touchSession(created.id);
  const session = { ...(deps.store.getSession(created.id, tenantId) ?? { ...created, title, mode: source.mode }), ...lineage, title };
  return session;
}

function forkSession(source: Session, tenantId: string, deps: RouteDeps, body: Record<string, unknown>): ForkResult {
  const quotaError = sessionQuotaError(deps, tenantId);
  if (quotaError) return { ok: false, status: 429, error: quotaError };
  let slice: Message[];
  try {
    slice = sliceForFork(nonSystemMessages(deps.store, source.id), body.messageId, body.boundary);
  } catch (error) {
    return { ok: false, status: 400, error: error instanceof Error ? error.message : String(error) };
  }
  const created = deps.store.createSession(
    source.model,
    source.provider,
    tenantId,
    source.workspace,
    source.workspaceId,
    source.agentMode ?? 'standard',
  );
  try {
    const session = persistForkContent(deps, created, source, tenantId, slice, body);
    return { ok: true, session, messageCount: slice.length };
  } catch (error) {
    try {
      deps.store.deleteSessions([created.id], tenantId);
    } catch {
      /* 失败清理不影响原始错误 */
    }
    throw error;
  }
}

function markdownOf(session: Session, messages: Message[], linkBySource?: Map<string, string>): string {
  const lines = [
    `# ${session.title || '未命名会话'}`,
    '',
    `- 会话 ID：\`${session.id}\``,
    `- 模型：\`${session.provider || '未知'}/${session.model || '未知'}\``,
    `- 模式：${session.mode}`,
    `- 导出时间：${new Date().toISOString()}`,
    '',
    '---',
    '',
  ];
  if (!messages.length) {
    lines.push('_暂无消息_', '');
    return lines.join('\n');
  }
  for (const message of messages) pushMarkdownMessage(lines, message, linkBySource);
  return `${lines.join('\n').trimEnd()}\n`;
}

function pushMarkdownMessage(lines: string[], message: Message, linkBySource?: Map<string, string>): void {
  if (message.role !== 'user' && message.role !== 'assistant') return;
  const body = (message.content ?? '').trim();
  if (!body && !message.images?.length) return;
  lines.push(message.role === 'user' ? '## 用户' : '## 助手', '');
  if (body) lines.push(body, '');
  if (!linkBySource) {
    if (message.images?.length) lines.push(`> 附图片 ${message.images.length} 张（导出仅保留数量）`, '');
    return;
  }
  for (const src of message.images ?? []) {
    const link = linkBySource?.get(src) ?? src;
    lines.push(...imageMarkdownLines(src, link, link.startsWith('images/')));
  }
}

function sendZipExport(res: Response, session: Session, messages: Message[]): void {
  const { assets, linkBySource } = extractImageAssets(messages.map((m) => m.images));
  const portableMessages = messages.map((m) =>
    m.images?.length ? { ...m, images: m.images.map((src) => linkBySource.get(src) ?? src) } : m,
  );
  const payload = { format: 'maharness.session.v1', exportedAt: new Date().toISOString(), session, messages: portableMessages };
  const zip = createStoreZip([
    { name: 'session.md', data: Buffer.from(markdownOf(session, messages, linkBySource), 'utf8') },
    { name: 'session.json', data: Buffer.from(JSON.stringify(payload, null, 2), 'utf8') },
    ...assets,
  ]);
  const safeId = session.id.replace(/[^A-Za-z0-9_-]/g, '_');
  res.setHeader('Content-Disposition', `attachment; filename="session-${safeId}.zip"`);
  res.type('application/zip').send(zip);
}

function sendExport(res: Response, session: Session, messages: Message[], format: string) {
  const visible = messages.filter((message) => !isHiddenMessage(message.role, message.content));
  const safeId = session.id.replace(/[^A-Za-z0-9_-]/g, '_');
  if (format === 'zip') return sendZipExport(res, session, visible);
  if (format === 'json') {
    const payload = {
      format: 'maharness.session.v1',
      exportedAt: new Date().toISOString(),
      session,
      messages: visible,
    };
    res.setHeader('Content-Disposition', `attachment; filename="session-${safeId}.json"`);
    res.type('application/json; charset=utf-8').send(JSON.stringify(payload, null, 2));
    return;
  }
  res.setHeader('Content-Disposition', `attachment; filename="session-${safeId}.md"`);
  res.type('text/markdown; charset=utf-8').send(markdownOf(session, messages));
}

type ExportFormat = 'markdown' | 'json' | 'zip';

function normalizeExportFormat(raw: unknown): ExportFormat | null {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : 'markdown';
  if (value === 'json' || value === 'zip') return value;
  if (value === 'markdown' || value === 'md') return 'markdown';
  return null;
}

export function registerSessionBranchRoutes(app: Express, deps: RouteDeps): void {
  app.post('/api/sessions/:id/fork', (req, res) => {
    const tenantId = tenantIdOf(req);
    const source = deps.store.getSession(req.params.id, tenantId);
    if (!source) return void res.status(404).json({ error: '会话不存在' });
    try {
      const result = forkSession(source, tenantId, deps, (req.body ?? {}) as Record<string, unknown>);
      if (!result.ok) return void res.status(result.status).json({ error: result.error });
      res.json({ session: result.session, messageCount: result.messageCount });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get('/api/sessions/:id/export', (req, res) => {
    const tenantId = tenantIdOf(req);
    const session = deps.store.getSession(req.params.id, tenantId);
    if (!session) return void res.status(404).json({ error: '会话不存在' });
    const format = normalizeExportFormat(req.query.format);
    if (!format) return void res.status(400).json({ error: '导出格式仅支持 markdown / json / zip' });
    sendExport(res, session, deps.store.listMessages(session.id), format);
  });
  registerSessionLineageRoutes(app, deps);
}
