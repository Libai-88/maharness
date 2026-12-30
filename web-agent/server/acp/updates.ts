/**
 * server/acp/updates.ts —— maharness 运行事件/审批与 ACP session/update、stopReason、request_permission 纯映射
 */
export function inferAcpToolKind(toolName: string): string {
  const n = toolName.toLowerCase();
  const groups: Array<[string, string[]]> = [
    ['read', ['read', 'get', 'search', 'grep', 'list']],
    ['edit', ['edit', 'patch', 'write', 'create', 'delete', 'move']],
    ['execute', ['exec', 'command', 'shell', 'powershell', 'bash']],
    ['fetch', ['fetch', 'http', 'browser']],
  ];
  for (const [kind, words] of groups) if (words.some((w) => n.includes(w))) return kind;
  return 'other';
}

type SessionUpdateEnvelope = Record<string, unknown>;

function chunkEnvelope(sessionId: string, update: Record<string, unknown>): SessionUpdateEnvelope[] {
  return [{ sessionId, update }];
}

function textDeltaUpdate(sessionId: string, updateType: string, data: Record<string, unknown>): SessionUpdateEnvelope[] {
  const text = typeof data.text === 'string' ? data.text : '';
  if (!text) return [];
  return chunkEnvelope(sessionId, { sessionUpdate: updateType, content: { type: 'text', text } });
}

function toolStartUpdate(sessionId: string, data: Record<string, unknown>): SessionUpdateEnvelope[] {
  const name = String(data.name || 'tool');
  return chunkEnvelope(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId: String(data.id || ''),
    title: name,
    kind: inferAcpToolKind(name),
    status: 'in_progress',
    rawInput: data.args || {},
  });
}

function toolResultUpdate(sessionId: string, data: Record<string, unknown>): SessionUpdateEnvelope[] {
  const summary = typeof data.summary === 'string' ? data.summary : JSON.stringify(data.summary || '');
  return chunkEnvelope(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId: String(data.id || ''),
    status: data.ok === false ? 'failed' : 'completed',
    content: [{ type: 'content', content: { type: 'text', text: summary } }],
    rawOutput: summary,
  });
}

/** 将 AgentEvent（{ type, data }）映射为 0..n 条 ACP session/update 通知载荷。 */
export function toSessionUpdates(sessionId: string, type: string, data: Record<string, unknown>): SessionUpdateEnvelope[] {
  if (type === 'delta') return textDeltaUpdate(sessionId, 'agent_message_chunk', data);
  if (type === 'reasoning') return textDeltaUpdate(sessionId, 'agent_thought_chunk', data);
  if (type === 'tool_start') return toolStartUpdate(sessionId, data);
  if (type === 'tool_result') return toolResultUpdate(sessionId, data);
  return [];
}

export function mapRunStatusToStopReason(status: string, aborted: boolean): string {
  if (aborted || status === 'cancelled' || status === 'aborted') return 'cancelled';
  if (status === 'succeeded' || status === 'completed') return 'end_turn';
  if (status === 'max_turns' || status === 'call_limit') return 'max_turn_requests';
  return 'end_turn';
}

/** ACP session/request_permission 返回 → 宿主 approve/deny；超时、取消、未知一律安全拒绝。 */
export function permissionResultToApproved(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const outcome = (result as { outcome?: unknown }).outcome;
  if (!outcome || typeof outcome !== 'object') return false;
  const o = outcome as { outcome?: unknown; optionId?: unknown };
  if (o.outcome !== 'selected' || typeof o.optionId !== 'string') return false;
  return o.optionId === 'allow-once' || o.optionId === 'allow-always';
}

/** 构造发给 IDE 客户端的 session/request_permission 载荷。 */
export function buildPermissionRequest(sessionId: string, info: { id: string; name?: string; summary?: string }): Record<string, unknown> {
  const title = info.name ? `${info.name} 请求执行` : '工具调用审批';
  return {
    sessionId,
    toolCall: {
      toolCallId: info.id,
      title: info.summary ? `${title}：${info.summary.slice(0, 120)}` : title,
      kind: inferAcpToolKind(info.name || ''),
      status: 'pending',
    },
    options: [
      { optionId: 'allow-once', name: '允许本次执行', kind: 'allow_once' },
      { optionId: 'reject-once', name: '拒绝本次调用', kind: 'reject_once' },
    ],
  };
}
