/**
 * history_edit：让模型自己管理「记忆」——查看、钉住、替换、删除、遗忘、摘要、恢复。
 *
 * 只改运行时 history 数组，不碰工作区；默认不进首轮工具面（discovery.onDemand），
 * 经 manage_tools 的 search/enable 显式加载后才看得到。
 *
 * v2 的底线：任何内容编辑都保留 role / tool_calls / tool_call_id 协议壳；
 * 删除工具消息时把发起它的 assistant 与同一组 tool 结果整组删除，绝不留下孤儿 tool。
 */
import type { LLMMessage, ToolDef, ToolResult } from '../../kernel/plugin-api';
import { estimateTokens } from '../../kernel/core-sdk/model';

const MAX_EDITS = 20;
const PREVIEW = 120;

type EditAction = 'list' | 'pin' | 'forget' | 'summarize' | 'replace' | 'drop' | 'restore';
type EditArgs = { action?: EditAction; indices?: number[]; content?: string };

const preview = (message: LLMMessage) => (message.content ?? '').replace(/\s+/g, ' ').slice(0, PREVIEW);
const isPinned = (message: LLMMessage) => message.context?.retention === 'required';

/** 快照只用于恢复内容，不参与正常编辑；深拷贝避免后续原位修改污染快照。 */
function cloneMessage(message: LLMMessage): LLMMessage {
  return {
    ...message,
    ...(message.context ? { context: { ...message.context } } : {}),
    ...(message.tool_calls ? { tool_calls: message.tool_calls.map((call) => ({ ...call, function: { ...call.function } })) } : {}),
  };
}

const keyOf = (message: LLMMessage, index: number) => message.context?.id ?? `index:${index}`;
const lastUserIndex = (history: LLMMessage[]) => history.map((item) => item.role).lastIndexOf('user');

function basicReason(history: LLMMessage[], index: number): string | undefined {
  const message = history[index];
  if (!message) return '索引不存在';
  if (message.role === 'system' || index === 0) return 'system 不可编辑';
  if (isPinned(message)) return '已 pin（required）';
  if (!['user', 'assistant', 'tool'].includes(message.role)) return `${message.role} 不可编辑`;
  return undefined;
}

function contentReason(history: LLMMessage[], index: number, action: EditAction): string | undefined {
  const reason = basicReason(history, index);
  if (reason) return reason;
  const message = history[index];
  if (!message) return undefined;
  if (message.role === 'assistant' && message.tool_calls?.length && action !== 'replace')
    return '含 tool_calls 的 assistant 只允许 replace 正文';
  if (index === lastUserIndex(history)) return '最后一条用户消息不可编辑';
  return undefined;
}

/** 删除保护：system、required、最后一条 user 都不可删。 */
function dropReason(history: LLMMessage[], index: number): string | undefined {
  const reason = basicReason(history, index);
  if (reason) return reason;
  if (index === lastUserIndex(history)) return '最后一条用户消息不可删除';
  return undefined;
}

/** 把一条消息扩展成「assistant + 它的全部 tool 结果」的安全删除组。 */
function dropGroup(history: LLMMessage[], index: number): number[] | string {
  const message = history[index];
  if (!message) return '索引不存在';
  if (message.role === 'assistant' && message.tool_calls?.length) {
    const ids = new Set(message.tool_calls.map((call) => call.id));
    return [
      index,
      ...history.flatMap((item, itemIndex) => (item.role === 'tool' && item.tool_call_id && ids.has(item.tool_call_id) ? [itemIndex] : [])),
    ];
  }
  if (message.role === 'tool' && message.tool_call_id) {
    const owner = history.findIndex(
      (item) => item.role === 'assistant' && item.tool_calls?.some((call) => call.id === message.tool_call_id),
    );
    if (owner < 0) return [index];
    const ownerMessage = history[owner];
    const calls = ownerMessage?.tool_calls ?? [];
    const ids = new Set(calls.map((call) => call.id));
    return [
      owner,
      ...history.flatMap((item, itemIndex) => (item.role === 'tool' && item.tool_call_id && ids.has(item.tool_call_id) ? [itemIndex] : [])),
    ];
  }
  return [index];
}

function pin(history: LLMMessage[], index: number): void {
  const message = history[index];
  if (!message) return;
  message.context = message.context
    ? { ...message.context, retention: 'required' }
    : {
        id: `history-edit:${index}`,
        source: 'history-edit',
        scope: 'history',
        trust: message.role === 'user' ? 'user' : 'reference',
        retention: 'required',
      };
}

function listResult(history: LLMMessage[]): ToolResult {
  return {
    ok: true,
    data: {
      action: 'list',
      total: history.length,
      tokens: estimateTokens(history.map((message) => message.content ?? '').join('\n')),
      messages: history.map((message, index) => ({
        index,
        role: message.role,
        tokens: estimateTokens(message.content ?? ''),
        pinned: isPinned(message),
        tool: message.tool_calls?.map((call) => call.function.name),
        preview: preview(message),
        canReplace: contentReason(history, index, 'replace') === undefined,
        canDrop: dropReason(history, index) === undefined,
      })),
    },
  };
}

function editResult(
  history: LLMMessage[],
  archive: Map<string, LLMMessage>,
  action: Exclude<EditAction, 'list' | 'drop' | 'restore'>,
  indices: number[],
  content?: string,
): ToolResult {
  const changed: number[] = [];
  const skipped: { index: number; reason: string }[] = [];
  for (const index of indices) {
    const reason = contentReason(history, index, action);
    if (reason) {
      skipped.push({ index, reason });
      continue;
    }
    const message = history[index];
    if (!message) continue;
    if (action !== 'pin') {
      const key = keyOf(message, index);
      if (!archive.has(key)) archive.set(key, cloneMessage(message));
    }
    if (action === 'pin') pin(history, index);
    else if (action === 'replace') message.content = content ?? '';
    else {
      const text = message.content ?? '';
      message.content =
        action === 'forget'
          ? '[已遗忘；如需原内容，长结果可用 recall_tool_result 取回，或用 history_edit restore 恢复]'
          : text.length > 300
            ? `${text.slice(0, 300)}…[已摘要]`
            : text;
    }
    changed.push(index);
  }
  return { ok: true, data: { action, changed, skipped } };
}

/** 删除时按组展开；组内只要有一条受保护消息，整组拒绝。 */
function dropResult(history: LLMMessage[], indices: number[]): ToolResult {
  const dropped = new Set<number>();
  const skipped: { index: number; reason: string }[] = [];
  for (const index of indices) {
    const group = dropGroup(history, index);
    if (typeof group === 'string') {
      skipped.push({ index, reason: group });
      continue;
    }
    if (group.every((item) => dropped.has(item))) continue;
    const reason = group.map((item) => dropReason(history, item)).find(Boolean);
    if (reason) {
      skipped.push({ index, reason });
      continue;
    }
    for (const item of group) dropped.add(item);
  }
  const removed = [...dropped].sort((a, b) => a - b);
  for (const index of [...removed].sort((a, b) => b - a)) history.splice(index, 1);
  return { ok: true, data: { action: 'drop', changed: removed, removed, skipped } };
}

function restoreResult(history: LLMMessage[], original: LLMMessage[], archive: Map<string, LLMMessage>, indices: number[]): ToolResult {
  const byId = new Map(original.flatMap((message) => (message.context?.id ? [[message.context.id, message] as const] : [])));
  const changed: number[] = [];
  const skipped: { index: number; reason: string }[] = [];
  for (const index of indices) {
    const message = history[index];
    if (!message) {
      skipped.push({ index, reason: '索引不存在（drop 过的消息不能按当前索引恢复）' });
      continue;
    }
    if (message.role === 'system') {
      skipped.push({ index, reason: 'system 不可编辑' });
      continue;
    }
    const key = keyOf(message, index);
    const source = archive.get(key) ?? (message.context?.id ? byId.get(message.context.id) : original[index]);
    if (!source || source.role !== message.role || source.tool_call_id !== message.tool_call_id) {
      skipped.push({ index, reason: '找不到同一条消息的原始内容' });
      continue;
    }
    message.content = source.content;
    archive.delete(key);
    changed.push(index);
  }
  return { ok: true, data: { action: 'restore', changed, skipped } };
}

export function createHistoryEditTool(history: LLMMessage[], original: LLMMessage[] = history): ToolDef {
  const snapshot = original.map(cloneMessage);
  const archive = new Map<string, LLMMessage>();
  return {
    version: '2.0.0',
    permissions: [],
    sideEffect: 'none',
    name: 'history_edit',
    description:
      '管理当前任务的上下文记忆（按当前历史顺序的 0 基索引）。action=list 查看；pin 钉住；replace 用 content 替换正文；forget 清空内容但保留协议壳；summarize 压成机械摘要；drop 删除消息（带 tool_calls 的 assistant 与同组 tool 结果会整组删除）；restore 恢复被 replace/forget/summarize 改写的正文。system、最后一条 user 和 required 消息不可改；每次最多 20 条。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'pin', 'forget', 'summarize', 'replace', 'drop', 'restore'] },
        indices: { type: 'array', items: { type: 'integer', minimum: 0 }, maxItems: MAX_EDITS },
        content: { type: 'string', description: 'replace 的新正文；其他 action 忽略' },
      },
      required: ['action'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        changed: { type: 'array', items: { type: 'integer' } },
        removed: { type: 'array', items: { type: 'integer' } },
        skipped: { type: 'array' },
        messages: { type: 'array' },
      },
      required: ['action'],
    },
    discovery: {
      onDemand: true,
      keywords: ['history', 'memory', 'forget', 'pin', 'summarize', 'replace', 'drop', 'restore', '记忆', '上下文'],
    },
    async handler(args: EditArgs): Promise<ToolResult> {
      const action = args.action ?? 'list';
      if (action === 'list') return listResult(history);
      const indices = [...new Set((args.indices ?? []).filter((index) => Number.isInteger(index) && index >= 0))].slice(0, MAX_EDITS);
      if (!indices.length) return { ok: false, error: '需要 indices（先 action=list 查看索引）' };
      if (action === 'replace' && typeof args.content !== 'string') return { ok: false, error: 'replace 需要 content' };
      if (action === 'drop') return dropResult(history, indices);
      if (action === 'restore') return restoreResult(history, snapshot, archive, indices);
      return editResult(history, archive, action, indices, args.content);
    },
  };
}

/** 空工具面（计划模式/受限子代理）保持为空；否则把 history_edit 作为按需工具挂上。 */
export function withHistoryEdit(tools: ToolDef[], history: LLMMessage[], enabled = true, original: LLMMessage[] = history): ToolDef[] {
  if (!enabled) return tools;
  return tools.length && !tools.some((tool) => tool.name === 'history_edit') ? [...tools, createHistoryEditTool(history, original)] : tools;
}

/** 按当前工具目录补注上下文；已注入的 context.id 不重复添加。 */
export function injectToolContext(
  history: LLMMessage[],
  tools: readonly ToolDef[],
  build?: (activeTools: readonly string[]) => LLMMessage[],
): void {
  if (!build) return;
  const activeTools = tools.map((tool) => tool.name);
  const injected = new Set(history.flatMap((message) => (message.context?.id ? [message.context.id] : [])));
  for (const message of build(activeTools)) {
    if (!message.context?.id || injected.has(message.context.id)) continue;
    injected.add(message.context.id);
    history.push(message);
  }
}
