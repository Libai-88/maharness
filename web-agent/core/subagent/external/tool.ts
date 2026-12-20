import type { PluginContext, ToolContext, ToolDef } from '../../../kernel/plugin-api';
import { findExternalAgent } from './registry';
import type { ExternalAgentAdapter, ExternalAgentMode } from './types';

interface ExternalToolArgs {
  objective?: string;
  agentId?: string;
  mode?: ExternalAgentMode;
}

function externalToolHandler(adapters: ExternalAgentAdapter[]) {
  return async (args: ExternalToolArgs, tctx: ToolContext) => {
    const objective = String(args.objective ?? '').trim();
    if (!objective) return { ok: false, error: '缺少 objective' };
    if (objective.length > 2000) return { ok: false, error: 'objective 过长（≤2000 字符）' };
    const agentId = args.agentId?.trim() || adapters[0]?.id;
    const adapter = agentId ? findExternalAgent(adapters, agentId) : undefined;
    if (!adapter) return { ok: false, error: `外部代理未启用或不存在：${agentId ?? '未配置'}` };
    const mode: ExternalAgentMode = args.mode === 'review' ? 'review' : 'read';
    const result = await adapter.run({
      objective,
      mode,
      workspace: tctx.sandboxRoot,
      signal: tctx.signal ?? tctx.runSignal,
    });
    return result.ok ? { ok: true, data: result } : { ok: false, error: result.error ?? '外部代理执行失败', data: result };
  };
}

export function externalAgentToolDef(adapters: ExternalAgentAdapter[]): ToolDef {
  return {
    version: '1.0.0',
    permissions: ['process'],
    group: 'delegate',
    delegates: true,
    name: 'run_external_agent',
    usage: 'run_external_agent {"objective":"审查这次改动","agentId":"可选"}',
    risk: 'medium',
    costHint: 'high',
    sideEffect: 'external',
    limits: '仅调用用户显式启用并配置的外部代理子进程；默认只读/审查模式，结果只交给当前父级；不读取外部代理密钥。',
    output: '{ok, answer, externalSessionId?, usage?, costStatus, durationMs}',
    timeoutMs: 130_000,
    description:
      '委派给用户显式启用的外部 Agent 子进程（只读/审查模式），与内部子代理隔离。' +
      '未配置外部代理时该工具不会出现在工具目录中；成本无法从外部代理返回时标为 unknown，不伪造为 0。',
    parameters: {
      type: 'object',
      properties: {
        objective: { type: 'string', description: '要外部代理独立完成的目标（≤2000 字符）' },
        agentId: { type: 'string', description: '可选；配置的外部代理 id，缺省使用第一个已启用代理' },
        mode: { type: 'string', enum: ['read', 'review'], description: '调用模式，默认 read' },
      },
      required: ['objective'],
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    handler: externalToolHandler(adapters),
  };
}

export function registerExternalAgentTool(ctx: PluginContext, adapters: ExternalAgentAdapter[]): void {
  if (!adapters.length) return;
  ctx.register({ kind: 'tool', tool: externalAgentToolDef(adapters) });
}
