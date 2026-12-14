import type { Dispatch, SetStateAction } from 'react';
import { toast } from 'sonner';
import type { ChatHandlers, ErrorKind } from '../api';
import type { ChatMessage, Session, TaskVerificationInfo } from '../types';
import type { RunInfo } from '../run-api';
import { applyToolResult } from './tool-result';
import { humanizeError, sys } from '../voice';

export type PendingStream = { id: string; content: string; reasoning: string };

export type StreamHandlerContext = {
  activeId: string | null;
  activeIdRef: { current: string | null };
  messagesRef: { current: ChatMessage[] };
  pendingStreamRef: { current: PendingStream | null };
  traceIdsRef: { current: Set<string> };
  queueStreamText: (id: string, patch: { content?: string; reasoning?: string }) => void;
  flushStreamBuffer: () => void;
  clearTraceSteps: () => void;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  setCurrentRun: (run: RunInfo | null) => void;
  setSquad: Dispatch<SetStateAction<Record<string, { total: number; done: number; failed: number; running: Record<string, string> }>>>;
  setStreamStatus: (status: string | null) => void;
  setBudgetHit: (hit: { cost: number; budget: number } | null) => void;
  setSessionCost: Dispatch<SetStateAction<number>>;
  setStreaming: (streaming: boolean) => void;
  onApprovalFromStream: ChatHandlers['onApprovalRequired'];
  refreshSessions: () => void;
};

type ToolResultArgs = Parameters<NonNullable<ChatHandlers['onToolResult']>>;
type VerificationStatus = 'verified' | 'partial' | 'failed';

function handleRun(context: StreamHandlerContext, run: RunInfo) {
  if (run.sessionId === context.activeIdRef.current) context.setCurrentRun(run);
}

function handleStart(context: StreamHandlerContext, assistantId: string, traceId: string) {
  if (traceId)
    context.setMessages((previous) => previous.map((message) => (message.id === assistantId ? { ...message, runId: traceId } : message)));
  context.traceIdsRef.current = traceId ? new Set([traceId]) : new Set();
  context.clearTraceSteps();
  // 新一轮开始：清掉上一轮的小队进度（否则"2/4"会挂在新对话上）
  const sessionId = context.activeIdRef.current ?? '';
  context.setSquad((previous) => ({ ...previous, [sessionId]: { total: 0, done: 0, failed: 0, running: {} } }));
}

function handleToolStart(context: StreamHandlerContext, assistantId: string, id: string | undefined, name: string, args: unknown) {
  context.flushStreamBuffer();
  context.setStreamStatus(null);
  context.setMessages((prev) =>
    prev.map((message) => {
      if (message.id !== assistantId) return message;
      // 这一轮转去办事了：此前流出的文本是说给它自己听的旁白，从正文挪走。
      const said = message.content.slice(message.retryFrom ?? 0).trim();
      return {
        ...message,
        narration: said ? [...(message.narration ?? []), said] : message.narration,
        content: '',
        retryFrom: undefined,
        tools: [...(message.tools ?? []), { id, name, args, status: 'running' as const, startedAt: Date.now() }],
      };
    }),
  );
}

function handleToolResult(context: StreamHandlerContext, assistantId: string, args: ToolResultArgs) {
  context.flushStreamBuffer();
  context.setMessages((prev) => applyToolResult(prev, assistantId, args));
}

function handleHandoff(context: StreamHandlerContext, role: string, objective: string) {
  // 角色移交：消息流插入系统通知；会话角色由后端持久化（刷新列表同步）
  context.flushStreamBuffer();
  context.setMessages((prev) => [
    ...prev,
    { id: `ho-${Date.now()}`, role: 'system', content: sys.handoff(role, objective), ts: Date.now() },
  ]);
  context.refreshSessions();
}

function handleVerification(
  context: StreamHandlerContext,
  assistantId: string,
  status: VerificationStatus,
  message: string,
  objective: string,
  checks: TaskVerificationInfo['checks'],
  evidence?: TaskVerificationInfo['evidence'],
) {
  context.setStreamStatus(message);
  context.setMessages((prev) =>
    prev.map((item) =>
      item.id === assistantId ? { ...item, taskVerification: { status, objective, checks, evidence: evidence ?? [] } } : item,
    ),
  );
}

function handleTaskInference(
  context: StreamHandlerContext,
  objective: string,
  inference: { confidence: number; basis: string; needsConfirmation: boolean; rationale: string },
) {
  if (!inference.needsConfirmation) return;
  context.flushStreamBuffer();
  context.setMessages((prev) => [
    ...prev,
    {
      id: `task-inference-${Date.now()}`,
      role: 'system',
      content: `目标“${objective}”缺少明确验收标准（置信度 ${Math.round(inference.confidence * 100)}%）：${inference.rationale}。可继续执行，补充验收条件后可自动校验结果。`,
      ts: Date.now(),
    },
  ]);
}

function handleRetry(context: StreamHandlerContext, assistantId: string, reason: 'attempt' | 'failover' | 'narration', detail?: string) {
  // provider 重试/换线路：截断边界记在消息上（含未冲刷增量），从该边界重新累积。
  const pending = context.pendingStreamRef.current;
  const base = context.messagesRef.current.find((message) => message.id === assistantId);
  const buffered = pending?.id === assistantId ? pending : null;
  const cutContent = (base?.content.length ?? 0) + (buffered?.content.length ?? 0);
  const cutReasoning = (base?.reasoning?.length ?? 0) + (buffered?.reasoning.length ?? 0);
  context.setMessages((prev) =>
    prev.map((message) => (message.id === assistantId ? { ...message, retryFrom: cutContent, retryFromReasoning: cutReasoning } : message)),
  );
  context.setStreamStatus(detail || (reason === 'failover' ? '这条线路没接通，换一个再说一遍…' : '刚才那下没接上，我再说一遍…'));
}

function handleDone(
  context: StreamHandlerContext,
  assistantId: string,
  data: { content: string; reasoning?: string; usage: { input: number; output: number }; cost: number; cached?: boolean },
) {
  context.flushStreamBuffer();
  context.setStreamStatus(null);
  context.setMessages((prev) =>
    prev.map((message) =>
      message.id === assistantId
        ? {
            ...message,
            content: data.content,
            reasoning: data.reasoning ?? message.reasoning,
            streaming: false,
            usage: data.usage,
            cost: data.cost,
            cached: data.cached,
          }
        : message,
    ),
  );
  context.setSessionCost((prev) => prev + (data.cost ?? 0));
}

function handleError(context: StreamHandlerContext, assistantId: string, error: string, kind?: ErrorKind) {
  context.flushStreamBuffer(); // 失败前已生成的部分内容保留可见
  context.setStreamStatus(null);
  const gentle = kind === 'aborted' || kind === 'busy';
  const humanized = humanizeError(error, kind);
  context.setMessages((prev) =>
    prev.map((message) =>
      message.id === assistantId
        ? {
            ...message,
            streaming: false,
            // 用户自己按的停止：留一条温和的话，而不是把取消说成故障
            stopped: kind === 'aborted' ? true : message.stopped,
            error: gentle ? (kind === 'busy' ? humanized.text : undefined) : humanized.text || error,
            errorRaw: gentle ? undefined : error,
            // 停止时正在说的那半句已经流出去了——归位到旁白，别让它凭空消失
            ...(kind === 'aborted'
              ? {
                  narration: message.content.trim() ? [...(message.narration ?? []), message.content.trim()] : message.narration,
                  content: '',
                }
              : {}),
          }
        : message,
    ),
  );
  if (!gentle && humanized.severe) toast.error(humanized.text);
  if (!gentle && humanized.hint) toast.warning(humanized.hint);
  context.setStreaming(false);
}

function handleEnd(context: StreamHandlerContext) {
  context.flushStreamBuffer();
  context.setStreamStatus(null);
  context.setStreaming(false);
  context.setSessions((prev) => prev.map((session) => (session.id === context.activeId ? { ...session, updatedAt: Date.now() } : session)));
}

/**
 * 流式回复处理器（send 与断点续跑共用；文本增量经 rAF 合帧批量提交）。
 * 实时路径刻意产出与 replayMessages() 完全相同的形状：开始办事的那几轮文本挪进
 * narration（旁白）、工具卡带 tool_call_id、「加入了群聊」交给渲染期派生。
 */
export function createStreamHandlers(context: StreamHandlerContext, assistantId: string): ChatHandlers {
  return {
    onRun: (run) => handleRun(context, run),
    onStart: (traceId) => handleStart(context, assistantId, traceId),
    onDelta: (text) => context.queueStreamText(assistantId, { content: text }),
    onReasoning: (text) => context.queueStreamText(assistantId, { reasoning: text }),
    onStatus: (text) => context.setStreamStatus(text),
    onToolStart: (id, name, args) => handleToolStart(context, assistantId, id, name, args),
    onToolResult: (...args) => handleToolResult(context, assistantId, args),
    onApprovalRequired: context.onApprovalFromStream,
    onHandoff: (role, objective) => handleHandoff(context, role, objective),
    onBudgetHit: (cost, budget) => context.setBudgetHit({ cost, budget }),
    onTaskVerified: (objective, checks, evidence) =>
      handleVerification(context, assistantId, 'verified', '任务验收通过（有执行证据）', objective, checks, evidence),
    onTaskPartial: (objective, checks, evidence) =>
      handleVerification(context, assistantId, 'partial', '任务部分完成（请查看未满足的验收条件）', objective, checks, evidence),
    onTaskFailed: (objective, checks, evidence) =>
      handleVerification(context, assistantId, 'failed', '任务验收未通过（已保留执行证据）', objective, checks, evidence),
    onTaskInference: (objective, inference) => handleTaskInference(context, objective, inference),
    onRetry: (reason, detail) => handleRetry(context, assistantId, reason, detail),
    onDone: (data) => handleDone(context, assistantId, data),
    onError: (error, kind) => handleError(context, assistantId, error, kind),
    onEnd: () => handleEnd(context),
  };
}
