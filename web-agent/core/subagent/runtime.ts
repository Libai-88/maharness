import type { PluginContext, ProviderDef } from '../../kernel/plugin-api';

export interface ChatService {
  providers: ProviderDef[];
  routeForTask?(
    taskText: string,
    routing: Record<string, string>,
    providers: ProviderDef[],
  ): { provider: ProviderDef; model: string } | undefined;
}

export interface SubagentRuntime {
  chat(): ChatService | undefined;
  withUserRules(base: string): string;
}

/** 反应性共效应：chat/rules 服务激活、停用或换主时自动更新引用。 */
export function createSubagentRuntime(ctx: PluginContext): SubagentRuntime {
  let chatSvc: ChatService | undefined;
  let rulesText = '';
  const chatDep = ctx.inject('service:chat', (value) => {
    chatSvc = value as ChatService | undefined;
  });
  ctx.inject('service:rules', (value) => {
    rulesText = (value as { promptBlock?: () => string } | undefined)?.promptBlock?.() ?? '';
  });
  chatSvc = chatDep.value as ChatService | undefined;
  return {
    chat: () => chatSvc,
    withUserRules: (base) => (rulesText ? `${base}\n\n【用户规则（与主会话一致，必须遵守）】\n${rulesText}` : base),
  };
}
