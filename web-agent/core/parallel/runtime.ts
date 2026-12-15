import type { PluginContext, ProviderDef } from '../../kernel/plugin-api';
import type { ProgressExtra, ProgressPhase } from './types';

export interface ParallelChatService {
  providers: ProviderDef[];
  routeForTask?(
    taskText: string,
    routing: Record<string, string>,
    providers: ProviderDef[],
  ): { provider: ProviderDef; model: string } | undefined;
}

export interface ParallelRuntime {
  chat(): ParallelChatService | undefined;
  withUserRules(base: string): string;
  emit(phase: ProgressPhase, taskId: string, objective: string, detail?: unknown, extra?: ProgressExtra): void;
}

/** 反应性共效应：chat/rules 服务激活、停用或换主时自动更新引用。 */
export function createParallelRuntime(ctx: PluginContext): ParallelRuntime {
  let chatSvc: ParallelChatService | undefined;
  let rulesText = '';
  const chatDep = ctx.inject('service:chat', (value) => {
    chatSvc = value as ParallelChatService | undefined;
  });
  ctx.inject('service:rules', (value) => {
    rulesText = (value as { promptBlock?: () => string } | undefined)?.promptBlock?.() ?? '';
  });
  chatSvc = chatDep.value as ParallelChatService | undefined;
  return {
    chat: () => chatSvc,
    withUserRules: (base) => (rulesText ? `${base}\n\n【用户规则（与主会话一致，必须遵守）】\n${rulesText}` : base),
    emit: (phase, taskId, objective, detail, extra) => {
      ctx.bus.emit({ type: 'parallel.progress', data: { phase, taskId, objective, detail, ...(extra ?? {}) }, ts: Date.now() });
    },
  };
}
