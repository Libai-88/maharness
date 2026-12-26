// core/chat/card-tools.ts —— 模型侧的交互工具：ask_user（结构化提问）与 request_secret（仅请求引用）。
// 两者都只通过 CardBoard 等待已认证 UI 响应；事件 card_required 让 Run SSE / SDK 知道卡片已出现。
import type { ToolContext, ToolDef, ToolResult } from '../../kernel/plugin-api';
import type { PendingCard } from './card-types';
import { globalCardBoard, normalizeSecretRef, type CardBoard } from './cards';

const DEFAULT_TIMEOUT_MIN = 10;
const MAX_TIMEOUT_MIN = 30;

function timeoutMinutes(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_TIMEOUT_MIN;
  return Math.min(MAX_TIMEOUT_MIN, Math.max(1, Math.floor(n)));
}

function cardEvent(card: PendingCard) {
  return {
    type: 'card_required' as const,
    cardId: card.id,
    kind: card.kind,
    title: card.title,
    ...(card.body ? { body: card.body } : {}),
    payload: card.payload,
    expiresAt: card.expiresAt,
  };
}

interface AskUserArgs {
  question?: string;
  title?: string;
  options?: unknown;
  allowFreeText?: boolean;
  timeoutMinutes?: number;
}

interface RequestSecretArgs {
  title?: string;
  secretRef?: string;
  description?: string;
  timeoutMinutes?: number;
}

function ownerFromContext(ctx: ToolContext) {
  return {
    tenantId: ctx.tenantId ?? 'default',
    ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
    ...(ctx.runId ? { runId: ctx.runId } : {}),
  };
}

async function runAskUser(board: CardBoard, args: AskUserArgs, ctx: ToolContext): Promise<ToolResult> {
  const minutes = timeoutMinutes(args.timeoutMinutes);
  const outcome = await board.askQuestion(
    {
      question: String(args.question ?? ''),
      title: args.title,
      options: args.options,
      allowFreeText: args.allowFreeText !== false,
      timeoutMs: minutes * 60_000,
      owner: ownerFromContext(ctx),
    },
    (card) => ctx.emitEvent?.(cardEvent(card)),
    ctx.signal,
  );
  if (outcome.status === 'answered' && outcome.result) {
    return { ok: true, data: { cardId: outcome.cardId ?? '', status: 'answered', answer: outcome.result } };
  }
  return cardFailure(outcome.status, outcome.error ?? '未获得用户回答');
}

async function runRequestSecret(board: CardBoard, args: RequestSecretArgs, ctx: ToolContext): Promise<ToolResult> {
  const secretRef = normalizeSecretRef(args.secretRef);
  if (!secretRef) return { ok: false, error: 'secretRef 格式不合法（仅字母数字 . _ / -，≤80 字符）' };
  const minutes = timeoutMinutes(args.timeoutMinutes);
  const outcome = await board.askSecret(
    {
      title: String(args.title ?? ''),
      description: args.description,
      secretRef,
      timeoutMs: minutes * 60_000,
      owner: ownerFromContext(ctx),
    },
    (card) => ctx.emitEvent?.(cardEvent(card)),
    ctx.signal,
  );
  if (outcome.status === 'submitted' && outcome.result) {
    return {
      ok: true,
      data: {
        cardId: outcome.cardId ?? '',
        status: 'submitted',
        secretRef: outcome.result.secretRef,
        masked: outcome.result.masked,
      },
    };
  }
  return cardFailure(outcome.status, outcome.error ?? '未获得密钥');
}

function cardFailure(status: string, error: string): ToolResult {
  if (status === 'expired') {
    return {
      ok: false,
      error: `等待用户响应超时：${error}`,
      data: { status },
      failure: { code: 'CARD_TIMEOUT', retryable: false, outcome: 'not_started' },
    };
  }
  return { ok: false, error: `用户未完成卡片响应：${error}`, data: { status }, governed: true };
}

function createAskUserTool(board: CardBoard): ToolDef {
  return {
    version: '1.0.0',
    permissions: [],
    group: 'read',
    name: 'ask_user',
    risk: 'low',
    costHint: 'low',
    sideEffect: 'none',
    output: '{cardId, status, answer?}',
    outputSchema: {
      type: 'object',
      required: ['cardId', 'status'],
      properties: { cardId: { type: 'string' }, status: { type: 'string' } },
    },
    description:
      '向用户展示结构化选项卡并等待回答（至少 2 个不同选项，可附自由文本）。' +
      '适用于需要用户在几个方案/偏好之间做决定时；不要用它询问密钥。等待超时或用户关闭会返回失败，请继续说明或采用保守默认。',
    usage: 'ask_user(question, options:[{label,description?},...], allowFreeText?)',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要问用户的问题（≤1000 字）' },
        title: { type: 'string', description: '卡片标题（可选，≤120 字）' },
        options: {
          type: 'array',
          minItems: 2,
          maxItems: 8,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              description: { type: 'string' },
            },
            required: ['label'],
          },
        },
        allowFreeText: { type: 'boolean', description: '是否允许用户输入自由回答（默认 true）' },
        timeoutMinutes: { type: 'number', description: '等待分钟数（1–30，默认 10）' },
      },
      required: ['question', 'options'],
    },
    handler: (args, ctx) => runAskUser(board, args as AskUserArgs, ctx),
  };
}

function createRequestSecretTool(board: CardBoard): ToolDef {
  return {
    version: '1.0.0',
    permissions: [],
    group: 'read',
    name: 'request_secret',
    risk: 'low',
    costHint: 'low',
    sideEffect: 'none',
    output: '{cardId, status, secretRef?, masked?}',
    outputSchema: {
      type: 'object',
      required: ['status'],
      properties: { cardId: { type: 'string' }, status: { type: 'string' }, secretRef: { type: 'string' }, masked: { type: 'string' } },
    },
    description:
      '请求用户通过安全密码输入框提供密钥/令牌（如 GitHub token）。密钥只会写入本机加密保管库，' +
      '本工具只返回引用 secretRef 与掩码 masked；绝不要在聊天或命令行里索要、复述或用普通工具读取密钥。',
    usage: 'request_secret(title, secretRef, description?)',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '密钥卡片标题（如“GitHub 访问令牌”）' },
        secretRef: { type: 'string', description: '保管库引用名，仅字母数字 . _ / -（≤80 字符）' },
        description: { type: 'string', description: '给用户的说明（用途、权限范围）' },
        timeoutMinutes: { type: 'number', description: '等待分钟数（1–30，默认 10）' },
      },
      required: ['title', 'secretRef'],
    },
    handler: (args, ctx) => runRequestSecret(board, args as RequestSecretArgs, ctx),
  };
}

export function createCardTools(board: CardBoard = globalCardBoard): ToolDef[] {
  return [createAskUserTool(board), createRequestSecretTool(board)];
}
