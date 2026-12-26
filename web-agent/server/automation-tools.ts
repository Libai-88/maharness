import type { ToolContext, ToolDef } from '../kernel/types';
import type { RunRecord } from '../kernel/run';
import type { AutomationDefinition, AutomationOccurrence, AutomationRunSummary } from './automations';
import { automationFailure } from './automation-errors';
import { AUTOMATION_TOOL_CAPABILITY, createReportDeliveryTool } from './automation-delivery/tool';

export interface AutomationToolHost {
  list(tenantId: string): AutomationDefinition[];
  occurrences(tenantId: string, id?: string): AutomationRunSummary[];
  get(tenantId: string, id: string): AutomationDefinition;
  create(tenantId: string, input: Record<string, unknown>, actor: 'user' | 'agent', sourceSessionId?: string): AutomationDefinition;
  update(
    tenantId: string,
    id: string,
    expectedRevision: number,
    patch: Record<string, unknown>,
    actor: 'user' | 'agent',
  ): AutomationDefinition;
  pause(tenantId: string, id: string, expectedRevision: number): AutomationDefinition;
  resume(tenantId: string, id: string, expectedRevision: number): AutomationDefinition;
  cancel(tenantId: string, id: string, expectedRevision: number): AutomationDefinition;
  runNow(tenantId: string, id: string, expectedRevision?: number): AutomationOccurrence;
  cancelRun(tenantId: string, id: string, runId: string): { occurrence: AutomationOccurrence; run: RunRecord };
  recordDeliveryProposal(args: Record<string, unknown>, ctx: ToolContext): { recorded: true; intent: 'quiet' | 'report'; note: string };
}

type ToolHandler = (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown> | unknown;
type MakeTool = (
  name: string,
  description: string,
  sideEffect: ToolDef['sideEffect'],
  properties: Record<string, unknown>,
  required: string[],
  handler: ToolHandler,
) => ToolDef;

const ID_SCHEMA = { type: 'string' };
const REVISION_SCHEMA = { type: 'integer', minimum: 1 };

const RETRY_POLICY_SCHEMA = {
  type: 'object',
  description: '失败自动重试策略：maxAttempts 含首次执行在内（1 表示不重试），backoffMs 为首轮等待，backoffMultiplier 为指数倍率。',
  properties: {
    maxAttempts: { type: 'integer', minimum: 1, maximum: 5 },
    backoffMs: { type: 'integer', minimum: 0, maximum: 3_600_000 },
    backoffMultiplier: { type: 'number', minimum: 1, maximum: 10 },
  },
  additionalProperties: false,
};

const MISFIRE_GRACE_SCHEMA = { type: 'integer', minimum: 0, maximum: 604_800_000 };

const TRIGGER_SCHEMA = {
  type: 'object',
  description:
    '使用预设触发器字段。once 示例：{type:"once",at:"2026-11-16T12:30:00Z"}；schedule 示例：{type:"schedule",recurrence:"weekly",dayOfWeek:1,time:"09:00",timeZone:"Asia/Shanghai"}；file 示例：{type:"file",path:"inbox/report.csv"}。',
  properties: {
    type: { type: 'string', enum: ['manual', 'once', 'schedule', 'file', 'url'] },
    at: { type: ['string', 'number'], description: '一次性任务的 ISO 8601 日期时间或 Unix 时间戳。' },
    runAt: { type: ['string', 'number'], description: 'at 的兼容别名。' },
    scheduledAt: { type: ['string', 'number'], description: 'at 的兼容别名。' },
    datetime: { type: ['string', 'number'], description: 'at 的兼容别名。' },
    when: { type: ['string', 'number'], description: 'at 的兼容别名。' },
    recurrence: { type: 'string', enum: ['daily', 'weekdays', 'weekly', 'monthly'] },
    cron: { type: 'string', description: '兼容常见五段 cron；系统只转换为每日、工作日、每周或每月预设。优先使用 recurrence。' },
    time: { type: 'string', description: '周期运行时间 HH:mm' },
    timeZone: { type: 'string', description: 'IANA 时区，如 Asia/Shanghai' },
    timezone: { type: 'string', description: 'timeZone 的兼容别名。' },
    dayOfWeek: { type: ['integer', 'string'], description: '每周触发日：0 为周日，1 为周一；也接受 Monday/周一。' },
    weekday: { type: ['integer', 'string'], description: 'dayOfWeek 的兼容别名。' },
    dayOfMonth: { type: ['integer', 'string'], description: '每月触发日 1-31。' },
    startAt: { type: ['string', 'number'], description: '可选周期起始时间，ISO 8601 或 Unix 时间戳' },
    path: { type: 'string', description: 'file 触发器使用的工作区相对路径，不能指向 outputs/ 或运行时目录' },
    filePath: { type: 'string', description: 'path 的兼容别名。' },
    watchPath: { type: 'string', description: 'path 的兼容别名。' },
    url: { type: 'string', description: 'url 触发器使用的公开 http/https 地址' },
  },
  required: ['type'],
  additionalProperties: false,
};

const MATERIALS_SCHEMA = {
  type: 'array',
  maxItems: 10,
  items: {
    type: 'object',
    properties: { id: { type: 'string' }, version: { type: 'string' } },
    required: ['id', 'version'],
    additionalProperties: false,
  },
};

const PATCH_SCHEMA = {
  type: 'object',
  description: '只传需要修改的字段；修改敏感字段（含重试策略与补跑窗口）后自动化会重新进入待确认状态。',
  properties: {
    name: { type: 'string' },
    prompt: { type: 'string' },
    trigger: TRIGGER_SCHEMA,
    materials: MATERIALS_SCHEMA,
    providerId: { type: 'string' },
    model: { type: 'string' },
    budgetUsd: { type: 'number', minimum: 0 },
    budgetPolicy: { type: 'string', enum: ['advisory', 'enforce'] },
    deliveryPolicy: { type: 'string', enum: ['inherit', 'report', 'conditional'] },
    retryPolicy: RETRY_POLICY_SCHEMA,
    misfireGraceMs: MISFIRE_GRACE_SCHEMA,
  },
  additionalProperties: false,
};

const CREATE_PROPERTIES = {
  name: { type: 'string' },
  prompt: { type: 'string' },
  trigger: TRIGGER_SCHEMA,
  materials: { type: 'array', maxItems: 10 },
  itemId: { type: 'string' },
  budgetUsd: { type: 'number', minimum: 0 },
  budgetPolicy: { type: 'string', enum: ['advisory', 'enforce'] },
  deliveryPolicy: {
    type: 'string',
    enum: ['inherit', 'report', 'conditional'],
    description:
      '结果投递策略：inherit 默认每次汇报；report 每次汇报；conditional 允许任务通过 report_delivery 提议静默，未提议时保守汇报。',
  },
  retryPolicy: RETRY_POLICY_SCHEMA,
  misfireGraceMs: {
    ...MISFIRE_GRACE_SCHEMA,
    description: '错过计划后的补跑窗口毫秒数，0 表示不补跑。',
  },
};

function makeToolFactory(): MakeTool {
  return (name, description, sideEffect, properties, required, handler) => ({
    name,
    description,
    version: '3.1.0',
    permissions: sideEffect === 'read' ? ['workspace.read'] : ['workspace.read', 'workspace.write'],
    risk: sideEffect === 'read' ? 'low' : 'medium',
    sideEffect,
    contentTrust: 'trusted',
    parameters: { type: 'object', properties, required, additionalProperties: false },
    outputSchema: { type: 'object' },
    discovery: {
      initial: false,
      pluginId: 'server.automations',
      pluginVersion: '3.1.0',
      keywords: ['自动化', '定时', '排期', 'trigger', 'automation'],
      capabilities: [AUTOMATION_TOOL_CAPABILITY],
    },
    async handler(toolArgs, ctx) {
      try {
        return { ok: true, data: await handler(toolArgs as Record<string, unknown>, ctx) };
      } catch (error) {
        return automationFailure(error);
      }
    },
  });
}

function readTools(host: AutomationToolHost, make: MakeTool): ToolDef[] {
  return [
    make('automation_list', '列出当前租户的自动化、状态、下次运行和触发条件。', 'read', {}, [], (_args, ctx) => ({
      automations: host.list(ctx.tenantId ?? 'default').map((item) => ({
        ...item,
        recent: host.occurrences(ctx.tenantId ?? 'default', item.id).slice(0, 3),
      })),
    })),
    make(
      'automation_get',
      '读取一条自动化及其最近执行记录。',
      'read',
      { id: ID_SCHEMA, historyLimit: { type: 'integer', minimum: 1, maximum: 50 } },
      ['id'],
      (args, ctx) => {
        const tenantId = ctx.tenantId ?? 'default';
        return {
          automation: host.get(tenantId, String(args.id)),
          occurrences: host.occurrences(tenantId, String(args.id)).slice(0, Number(args.historyLimit ?? 20)),
        };
      },
    ),
  ];
}

function writeTools(host: AutomationToolHost, make: MakeTool): ToolDef[] {
  return [
    make(
      'automation_create',
      '创建自动化。用户明确要求的一次性时间任务可直接生效；周期、文件和 URL 触发器会保持待确认，必须由用户在界面确认。一次性时间使用 ISO 8601；周期使用 recurrence+time+timeZone 预设字段，不使用 cron。',
      'write',
      CREATE_PROPERTIES,
      ['name', 'prompt', 'trigger'],
      (args, ctx) =>
        host.create(
          ctx.tenantId ?? 'default',
          { ...(args as Record<string, unknown>), providerId: ctx.providerId, model: ctx.model },
          'agent',
          ctx.sessionId,
        ),
    ),
    make(
      'automation_update',
      '修改自动化。先读取 automation_get 的 revision；patch 只放需要修改的字段。修改名称、任务、触发器、资料、模型、重试策略或补跑窗口后重新进入待确认状态。',
      'write',
      { id: ID_SCHEMA, revision: REVISION_SCHEMA, patch: PATCH_SCHEMA },
      ['id', 'revision', 'patch'],
      (args, ctx) =>
        host.update(
          ctx.tenantId ?? 'default',
          String(args.id),
          Number(args.revision),
          (args.patch ?? {}) as Record<string, unknown>,
          'agent',
        ),
    ),
  ];
}

function controlTools(host: AutomationToolHost, make: MakeTool): ToolDef[] {
  const d = (ctx: ToolContext) => ctx.tenantId ?? 'default';
  const rd = { id: ID_SCHEMA, revision: REVISION_SCHEMA };
  return [
    make('automation_pause', '暂停自动化；已经运行的任务不受影响。', 'write', rd, ['id', 'revision'], (args, ctx) =>
      host.pause(d(ctx), String(args.id), Number(args.revision)),
    ),
    make('automation_resume', '恢复一个已确认的自动化。', 'write', rd, ['id', 'revision'], (args, ctx) =>
      host.resume(d(ctx), String(args.id), Number(args.revision)),
    ),
    make('automation_run', '立即运行一个已启用的自动化，并创建可追踪任务。', 'external', rd, ['id'], (args, ctx) =>
      host.runNow(d(ctx), String(args.id), args.revision === undefined ? undefined : Number(args.revision)),
    ),
    make('automation_cancel', '取消自动化；不会再创建新运行。', 'write', rd, ['id', 'revision'], (args, ctx) =>
      host.cancel(d(ctx), String(args.id), Number(args.revision)),
    ),
    make(
      'automation_cancel_run',
      '停止指定自动化的一次运行；不会取消自动化定义或未来计划。先读取 automation_get 获取 runId。',
      'external',
      { id: ID_SCHEMA, runId: { type: 'string' } },
      ['id', 'runId'],
      (args, ctx) => host.cancelRun(d(ctx), String(args.id), String(args.runId)),
    ),
  ];
}

export function createAutomationTools(host: AutomationToolHost): ToolDef[] {
  const make = makeToolFactory();
  return [
    ...readTools(host, make),
    ...writeTools(host, make),
    ...controlTools(host, make),
    createReportDeliveryTool((args, ctx) => host.recordDeliveryProposal(args, ctx)),
  ];
}
