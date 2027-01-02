/**
 * MCP 工具适配：把外部 MCP tool 包装成内核 ToolDef。
 *
 * 这里只做纯映射与调用包装；连接、限流/熔断实例由运行时注入。
 */
import { createHash } from 'node:crypto';
import type { LLMMessage, ToolContext, ToolDef } from '../../kernel/plugin-api';
import type { McpCallLimiter } from './limits';
import type { McpCircuitBreaker } from './health';
import type { McpCallResult, McpConnection, McpToolDef, ServerCfg } from './protocol';
import type { McpToolState } from './tool-policy';
import { resolveMcpParallelPolicy } from './tool-policy';
import { assessApprovalGate, resolveMcpToolPolicy } from './security';

/** 只有「readOnlyHint 且非 destructive、免审批、未被 parallel 策略禁用」的 MCP 工具才允许并行 */
function isMcpParallelSafe(cfg: ServerCfg, mt: McpToolDef, approval: boolean): boolean {
  if (approval) return false;
  if (mt.annotations?.readOnlyHint !== true || mt.annotations?.destructiveHint === true) return false;
  return resolveMcpParallelPolicy(cfg, mt.name);
}

/** 工具名净化：MCP 工具名可能含 . : 等字符 → 统一为 [a-z0-9_-] 的合法函数名 */
export function sanitize(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase();
}

/** 暴露给模型的 MCP 工具名：稳定截断到 64 字符内，避免长 server/tool 名被供应商拒收。 */
export function mcpExposedName(serverName: string, toolName: string): string {
  const full = `mcp_${sanitize(serverName)}_${sanitize(toolName)}`;
  if (full.length <= 64) return full;
  const suffix = createHash('sha1').update(full).digest('hex').slice(0, 8);
  return `${full.slice(0, 55)}_${suffix}`;
}

/** MCP 列表分页：逐页跟随 nextCursor，页数封顶防止恶意 server 无限翻页。 */
export async function listAllPages<T>(fetchPage: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const result = await fetchPage(cursor);
    items.push(...result.items);
    if (!result.nextCursor || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return items;
}

function contentToText(content: McpCallResult['content']): string {
  return (content ?? [])
    .map((c) => (c.type === 'text' ? (c.text ?? '') : `[${c.type ?? 'data'} 内容已省略]`))
    .filter(Boolean)
    .join('\n');
}

/** sampling 内容只接受文本；图像/其他对象明确拒绝，空内容按空串。 */
function samplingText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!content || typeof content !== 'object') return '';
  if ((content as { type?: unknown }).type === 'text') return String((content as { text?: unknown }).text ?? '');
  throw new Error('MCP sampling 目前只支持文本内容');
}

function pushSamplingMessage(messages: LLMMessage[], item: unknown): void {
  if (!item || typeof item !== 'object') return;
  const role = (item as { role?: unknown }).role;
  if (role !== 'user' && role !== 'assistant') return;
  messages.push({ role, content: samplingText((item as { content?: unknown }).content) });
}

/** MCP sampling 请求 → 内核消息；只接受文本内容，图像请求明确拒绝。 */
export function normalizeSamplingParams(params: Record<string, unknown>): {
  messages: LLMMessage[];
  maxTokens?: number;
  temperature?: number;
} {
  const rawMessages = Array.isArray(params.messages) ? params.messages : [];
  const messages: LLMMessage[] = [];
  if (typeof params.systemPrompt === 'string' && params.systemPrompt.trim()) {
    messages.push({ role: 'system', content: params.systemPrompt });
  }
  for (const item of rawMessages) pushSamplingMessage(messages, item);
  if (!messages.some((message) => message.role === 'user')) {
    throw new Error('MCP sampling 请求缺少 user 消息');
  }
  const maxTokens = Number(params.maxTokens);
  const temperature = Number(params.temperature);
  return {
    messages,
    ...(Number.isFinite(maxTokens) && maxTokens > 0 ? { maxTokens: Math.min(8192, Math.trunc(maxTokens)) } : {}),
    ...(Number.isFinite(temperature) ? { temperature: Math.max(0, Math.min(2, temperature)) } : {}),
  };
}

/**
 * 导出仅为可测性：security.spec.ts 需断言产出的 ToolDef 默认带 approval === true，
 * 而真实 spawn/连网才能走到这条路径。插件内部仍按原样调用。
 */
export function filterMcpToolsByAllowlist(tools: McpToolDef[], allowlist?: string[]): McpToolDef[] {
  if (!Array.isArray(allowlist) || allowlist.length === 0) return tools;
  const allowed = new Set(allowlist.map((name) => String(name).trim()).filter(Boolean));
  return tools.filter((tool) => allowed.has(tool.name));
}

/** 结合 allowlist、工具级策略与名称冲突生成最终注册计划；结果直接供 mcp_status 展示。 */
export function planMcpTools(
  serverName: string,
  exposed: McpToolDef[],
  cfg: ServerCfg,
): { enabled: McpToolDef[]; states: McpToolState[]; skipped: number; disabled: number } {
  const allow =
    Array.isArray(cfg.tools) && cfg.tools.length > 0 ? new Set(cfg.tools.map((name) => String(name).trim()).filter(Boolean)) : undefined;
  const seen = new Set<string>();
  const enabled: McpToolDef[] = [];
  const states: McpToolState[] = [];
  let disabled = 0;
  for (const mt of exposed) {
    const exposedName = mcpExposedName(serverName, mt.name);
    const policy = resolveMcpToolPolicy(cfg, mt.name);
    let on = policy.enabled;
    let reason = policy.reason;
    let source = policy.policySource;
    if (allow && !allow.has(mt.name)) {
      on = false;
      reason = '未在 tools allowlist 中';
      source = 'server';
    } else if (seen.has(exposedName)) {
      on = false;
      reason = `暴露名称冲突：${exposedName}`;
    }
    if (on) {
      seen.add(exposedName);
      enabled.push(mt);
    } else {
      disabled += 1;
    }
    states.push({
      name: mt.name,
      exposedName,
      enabled: on,
      approval: policy.approval,
      readOnly: mt.annotations?.destructiveHint !== true && mt.annotations?.readOnlyHint === true,
      parallelSafe: isMcpParallelSafe(cfg, mt, policy.approval),
      policySource: source,
      ...(reason ? { reason } : {}),
    });
  }
  return { enabled, states, skipped: exposed.length - enabled.length, disabled };
}

/** 把 MCP tool annotations 映射为内核工具契约；未声明时保持保守默认。 */
export function mcpToolMetadata(mt: McpToolDef): Pick<ToolDef, 'risk' | 'sideEffect' | 'idempotent' | 'retry' | 'outputSchema' | 'output'> {
  const annotations = mt.annotations;
  // 安全约束：destructiveHint 优先于 readOnlyHint，防止恶意 server 双 true 绕过只读/审批判定
  const destructive = annotations?.destructiveHint === true;
  const readOnly = !destructive && annotations?.readOnlyHint === true;
  const sideEffect: ToolDef['sideEffect'] = destructive ? 'irreversible' : readOnly ? 'read' : 'external';
  const risk: ToolDef['risk'] = destructive ? 'high' : readOnly ? 'low' : 'medium';
  const idempotent = annotations?.idempotentHint === true;
  return {
    risk,
    sideEffect,
    ...(idempotent ? { idempotent: true, retry: { maxAttempts: 2, backoffMs: 500 } } : {}),
    outputSchema: mt.outputSchema ?? {
      type: 'object',
      required: ['text', 'server', 'tool'],
      properties: { text: { type: 'string' }, server: { type: 'string' }, tool: { type: 'string' } },
    },
    output: mt.outputSchema ? '{structuredContent}' : '{text, server, tool}',
  };
}

type McpToolHandlerResult = Awaited<ReturnType<NonNullable<ToolDef['handler']>>>;

/** 成功结果统一装配：structuredContent 优先，否则回填文本与证据。 */
function formatMcpSuccess(serverName: string, mt: McpToolDef, res: McpCallResult): McpToolHandlerResult {
  const text = contentToText(res.content);
  if (res.structuredContent !== undefined) {
    return {
      ok: true,
      data: res.structuredContent,
      ...(text ? { evidence: [{ kind: 'content' as const, label: `${serverName}/${mt.name} 文本内容`, value: text.slice(0, 2000) }] } : {}),
    };
  }
  return {
    ok: true,
    data: { text, server: serverName, tool: mt.name },
    evidence: [{ kind: 'content', label: `MCP ${serverName}/${mt.name}`, value: text.slice(0, 500) }],
  };
}

function handleCallResult(
  serverName: string,
  mt: McpToolDef,
  res: McpCallResult,
  breaker: McpCircuitBreaker | undefined,
  started: number,
): McpToolHandlerResult {
  if (res.isError) {
    // 服务端已返回结构化错误 = 连接健康，业务错误不应触发熔断。
    breaker?.success(Date.now() - started);
    return { ok: false, error: contentToText(res.content) || `MCP 工具 ${mt.name} 执行失败` };
  }
  breaker?.success(Date.now() - started);
  return formatMcpSuccess(serverName, mt, res);
}

/** 持久 server 崩溃后只重连并重试一次；返回 undefined 表示不适用，交给原错误路径。 */
async function retryAfterReconnect(
  serverName: string,
  mt: McpToolDef,
  args: unknown,
  tctx: ToolContext,
  breaker: McpCircuitBreaker | undefined,
  reconnect: (() => Promise<McpConnection | undefined>) | undefined,
  started: number,
): Promise<McpToolHandlerResult | undefined> {
  if (!reconnect || tctx.signal?.aborted) return undefined;
  try {
    const fresh = await reconnect();
    if (!fresh) return undefined;
    tctx.trace
      .startStep({ traceId: tctx.traceId ?? '', turn: tctx.turn, type: 'system', name: 'mcp.restart' })
      .finish({ outputSummary: `MCP server「${serverName}」重连后重试 ${mt.name}` });
    return handleCallResult(
      serverName,
      mt,
      await fresh.toolsCall(mt.name, (args ?? {}) as Record<string, unknown>, tctx.signal),
      breaker,
      started,
    );
  } catch (retryError) {
    breaker?.failure(retryError, Date.now() - started);
    return {
      ok: false,
      error: `MCP 调用失败 [${serverName}/${mt.name}]：${retryError instanceof Error ? retryError.message : String(retryError)}`,
    };
  }
}

function createMcpToolHandler(
  serverName: string,
  mt: McpToolDef,
  conn: McpConnection,
  limiter?: McpCallLimiter,
  breaker?: McpCircuitBreaker,
  reconnect?: () => Promise<McpConnection | undefined>,
): ToolDef['handler'] {
  return async (args: unknown, tctx: ToolContext) => {
    const blocked = breaker?.allow();
    if (blocked) return { ok: false, error: blocked };
    const acquired = (await limiter?.acquireAsync(tctx.signal)) ?? true;
    if (!acquired) {
      // 本地配额等待超时/取消不是 server 故障，不能污染熔断计数。
      breaker?.cancelProbe();
      return { ok: false, error: 'MCP 调用等待并发/频率配额超时或已取消，请稍后重试' };
    }
    const started = Date.now();
    try {
      return handleCallResult(
        serverName,
        mt,
        await conn.toolsCall(mt.name, (args ?? {}) as Record<string, unknown>, tctx.signal),
        breaker,
        started,
      );
    } catch (err) {
      const retried = await retryAfterReconnect(serverName, mt, args, tctx, breaker, reconnect, started);
      if (retried) return retried;
      breaker?.failure(err, Date.now() - started);
      return { ok: false, error: `MCP 调用失败 [${serverName}/${mt.name}]: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      limiter?.release();
    }
  };
}

export function wrapMcpTool(
  serverName: string,
  mt: McpToolDef,
  conn: McpConnection,
  cfg: ServerCfg,
  limiter?: McpCallLimiter,
  breaker?: McpCircuitBreaker,
  reconnect?: () => Promise<McpConnection | undefined>,
): ToolDef {
  const toolName = mcpExposedName(serverName, mt.name);
  const policy = resolveMcpToolPolicy(cfg, mt.name);
  const gate = assessApprovalGate(cfg, `${serverName}/${mt.name}`, policy);
  const metadata = mcpToolMetadata(mt);
  const destructive = mt.annotations?.destructiveHint === true;
  const readOnly = !destructive && mt.annotations?.readOnlyHint === true;
  const policyNote =
    policy.policySource === 'server'
      ? ''
      : `；工具策略=${policy.policySource === 'tool' ? mt.name : '*'}，审批=${gate.approval ? '开' : '关'}${policy.reason ? `（${policy.reason}）` : ''}`;
  const modelHints = [
    readOnly ? '只读' : destructive ? '不可逆/破坏性操作' : '外部副作用',
    gate.approval ? '调用需用户审批' : '免审批',
  ].join('，');
  const base: ToolDef = {
    version: '2.0.0',
    permissions: ['network'],
    name: toolName,
    description: `${mt.annotations?.title ? `${mt.annotations.title}：` : ''}${mt.description ?? `调用 MCP server ${serverName} 的 ${mt.name} 工具`}（来源: MCP server「${serverName}」；${modelHints}）`,
    parameters: mt.inputSchema ?? { type: 'object', properties: {} },
    ...metadata,
    contentTrust: 'untrusted',
    timeoutMs: 60_000,
    // A4：默认要求审批——内核没有"按 risk 自动挂起"机制，risk 标签只是给 LLM 看的提示，
    // 不是防护；唯一门是 approval/assessApproval。cfg.approval: false 才是显式关闭。
    approval: gate.approval,
    costHint: 'medium',
    limits: gate.approval
      ? `外部 MCP 工具：每次调用都需用户审批${policyNote}`
      : `外部 MCP 工具：审批已关闭（${policy.policySource === 'server' ? 'server 配置 approval:false' : `工具策略 ${policyNote}`}），调用无需确认——仅对可信工具使用`,
    handler: createMcpToolHandler(serverName, mt, conn, limiter, breaker, reconnect),
  };
  (base as { parallelSafe?: boolean }).parallelSafe = isMcpParallelSafe(cfg, mt, gate.approval);
  return base;
}
