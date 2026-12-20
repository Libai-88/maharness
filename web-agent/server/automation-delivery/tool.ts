import type { ToolContext, ToolDef } from '../../kernel/types';

export const AUTOMATION_TOOL_CAPABILITY = {
  id: 'automation',
  name: '任务自动化',
  description: '按时间、文件变化或公开 URL 变化创建并运行可追踪任务。',
  tools: [
    'automation_list',
    'automation_get',
    'automation_create',
    'automation_update',
    'automation_pause',
    'automation_resume',
    'automation_run',
    'automation_cancel',
    'automation_cancel_run',
    'report_delivery',
  ],
  aliases: ['定时任务', '周期任务', '文件监控', '网址监控'],
  inputs: ['prompt', 'schedule', 'workspace-file', 'public-url'],
  outputs: ['run', 'result', 'history'],
  risk: 'medium' as const,
  sideEffect: 'external' as const,
};

/** 仅对 automation origin 的 Run 可见；普通 Run 的 executor 会过滤掉此工具。 */
export function createReportDeliveryTool(handler: (args: Record<string, unknown>, ctx: ToolContext) => unknown): ToolDef {
  return {
    name: 'report_delivery',
    description:
      '仅在自动化运行中可用：向宿主提交本次结果是否需要汇报的结构化提议。intent=quiet 表示条件满足可不打扰用户；intent=report 表示需要汇报。失败、中断、待审批、验收失败与未知状态始终由宿主优先处理，不能静默隐藏。',
    version: '3.0.0',
    permissions: [],
    risk: 'low',
    sideEffect: 'none',
    contentTrust: 'trusted',
    parameters: {
      type: 'object',
      properties: {
        intent: { type: 'string', enum: ['quiet', 'report'] },
        reason: { type: 'string', description: '简短说明判定依据' },
      },
      required: ['intent'],
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    discovery: {
      initial: true,
      pluginId: 'server.automations',
      pluginVersion: '3.0.0',
      keywords: ['自动化', '投递', '静默', 'automation', 'delivery'],
      capabilities: [AUTOMATION_TOOL_CAPABILITY],
    },
    async handler(toolArgs, ctx) {
      try {
        const data = await handler(toolArgs as Record<string, unknown>, ctx);
        return { ok: true, data };
      } catch (error) {
        const coded = error as { code?: string; message?: string };
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          data: { hint: '仅在自动化运行中提交有效投递提议；不确定时请选择 report。' },
          failure: { code: coded.code ?? 'DELIVERY_PROPOSAL_FAILED', retryable: false, outcome: 'not_started' },
        };
      }
    },
  };
}
