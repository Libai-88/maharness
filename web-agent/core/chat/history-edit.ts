/**
 * history_edit：让模型自己管理「记忆」——查看、钉住、遗忘、机械摘要。
 *
 * 只改运行时 history 数组，不碰工作区；默认不进首轮工具面（discovery.onDemand），
 * 经 discover_tools / enable_tools 显式加载后才看得到。
 */
import type { LLMMessage, ToolDef, ToolResult } from '../../kernel/plugin-api';
import { estimateTokens } from '../../kernel/core-sdk/model';

const MAX_EDITS = 20;
const PREVIEW = 120;

type EditAction = 'list' | 'pin' | 'forget' | 'summarize';
type EditArgs = { action?: EditAction; indices?: number[] };

const preview = (message: LLMMessage) => (message.content ?? '').replace(/\s+/g, ' ').slice(0, PREVIEW);
const isPinned = (message: LLMMessage) => message.context?.retention === 'required';

function editableReason(history: LLMMessage[], index: number): string | undefined {
  const message = history[index];
  if (!message) return '索引不存在';
  if (index === 0) return 'system 不可编辑';
  if (isPinned(message)) return '已 pin（required）';
  if (message.role === 'assistant' && message.tool_calls?.length) return '含 tool_calls 的 assistant 消息不可编辑';
  const lastUser = history.map((item) => item.role).lastIndexOf('user');
  if (index === lastUser) return '最后一条用户消息不可编辑';
  if (!['user', 'assistant', 'tool'].includes(message.role)) return `${message.role} 不可编辑`;
  return undefined;
}

function pin(history: LLMMessage[], index: number): void {
  const message = history[index]!;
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
      })),
    },
  };
}

function editResult(history: LLMMessage[], action: Exclude<EditAction, 'list'>, indices: number[]): ToolResult {
  const changed: number[] = [];
  const skipped: { index: number; reason: string }[] = [];
  for (const index of indices) {
    const reason = editableReason(history, index);
    if (reason) {
      skipped.push({ index, reason });
      continue;
    }
    if (action === 'pin') pin(history, index);
    else {
      const message = history[index]!;
      const content = message.content ?? '';
      message.content =
        action === 'forget'
          ? '[已遗忘；如需原内容，长结果可用 recall_tool_result 取回]'
          : content.length > 300
            ? `${content.slice(0, 300)}…[已摘要]`
            : content;
    }
    changed.push(index);
  }
  return { ok: true, data: { action, changed, skipped } };
}

export function createHistoryEditTool(history: LLMMessage[]): ToolDef {
  return {
    version: '1.0.0',
    permissions: [],
    sideEffect: 'none',
    name: 'history_edit',
    description:
      '管理当前任务的上下文记忆（按当前历史顺序的 0 基索引）。action=list 先看有哪些消息；pin 钉住关键消息；forget 清空内容但保留消息壳（长结果可用 recall_tool_result 取回）；summarize 把长内容压成机械摘要。每次最多 20 条。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'pin', 'forget', 'summarize'] },
        indices: { type: 'array', items: { type: 'integer', minimum: 0 }, maxItems: MAX_EDITS },
      },
      required: ['action'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        changed: { type: 'array', items: { type: 'integer' } },
        skipped: { type: 'array' },
        messages: { type: 'array' },
      },
      required: ['action'],
    },
    discovery: { onDemand: true, keywords: ['history', 'memory', 'forget', 'pin', 'summarize', '记忆', '上下文'] },
    async handler(args: EditArgs): Promise<ToolResult> {
      const action = args.action ?? 'list';
      if (action === 'list') return listResult(history);
      const indices = [...new Set((args.indices ?? []).filter((index) => Number.isInteger(index) && index >= 0))].slice(0, MAX_EDITS);
      if (!indices.length) return { ok: false, error: '需要 indices（先 action=list 查看索引）' };
      return editResult(history, action, indices);
    },
  };
}

/** 空工具面（计划模式/受限子代理）保持为空；否则把 history_edit 作为按需工具挂上。 */
export function withHistoryEdit(tools: ToolDef[], history: LLMMessage[], enabled = true): ToolDef[] {
  if (!enabled) return tools;
  return tools.length && !tools.some((tool) => tool.name === 'history_edit') ? [...tools, createHistoryEditTool(history)] : tools;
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
