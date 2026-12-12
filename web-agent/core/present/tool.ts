/**
 * core/present/tool.ts —— present_view 工具。
 *
 * 模型侧只多这一个工具：它把已有工具结果编译成 ViewPayload，
 * 不直接执行工具、不生成 React/JSX、不内联 HTML。
 */
import type { ToolContext, ToolDef, ToolResult } from '../../kernel/plugin-api';
import type { ViewAction, ViewPayload, ViewSpec } from '../../contracts/ui';
import { VIEW_SCHEMA_VERSION } from '../../contracts/ui';
import { compilePayload, isRecipeId } from './compile';
import { CATALOG_PROMPT, RECIPES, type RecipeId } from './recipes';
import { resolveSources, type ResolvedSources, type SourcesArg } from './sources';
import { validateViewPayload } from './validate';

export interface PresentViewArgs {
  action?: 'render' | 'catalog';
  recipe?: RecipeId;
  sources?: SourcesArg;
  data?: Record<string, unknown>;
  spec?: ViewSpec;
  actions?: ViewAction[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function buildPayload(
  args: PresentViewArgs,
  resolved: ResolvedSources,
): { ok: true; payload: ViewPayload; recipe?: RecipeId } | { ok: false; error: string } {
  const state = resolved.state;
  if (args.spec !== undefined) {
    if (!isRecord(args.spec) || typeof args.spec.root !== 'string' || !isRecord(args.spec.elements)) {
      return { ok: false, error: 'spec 必须是 {root,elements} 的 ViewSpec v1' };
    }
    const payload: ViewPayload = {
      v: VIEW_SCHEMA_VERSION,
      spec: args.spec,
      ...(Object.keys(state).length ? { state } : {}),
      ...(Array.isArray(args.actions) && args.actions.length ? { actions: args.actions.slice(0, 12) } : {}),
      meta: {
        generatedBy: 'tool',
        createdAt: Date.now(),
        ...(resolved.firstId ? { sourceToolCallId: resolved.firstId } : {}),
        ...(resolved.firstKey ? { sourceName: resolved.firstKey } : {}),
      },
    };
    return { ok: true, payload };
  }
  if (!isRecipeId(args.recipe)) {
    return { ok: false, error: '缺少 recipe（或传 spec）；先用 action=catalog 查看版式' };
  }
  const recipe = args.recipe;
  if (!isRecord(args.data)) {
    return { ok: false, error: 'render 需要 data 对象（没有来源时也要给标题/结论等字面量）' };
  }
  const payload = compilePayload(recipe, args.data, state, {
    sourceToolCallId: resolved.firstId,
    sourceName: resolved.firstKey,
  });
  if (Array.isArray(args.actions) && args.actions.length) payload.actions = args.actions.slice(0, 12);
  return { ok: true, payload, recipe };
}

function renderPayload(args: PresentViewArgs, resolved: ResolvedSources): ToolResult {
  const built = buildPayload(args, resolved);
  if (!built.ok) return built;
  const { payload, recipe } = built;

  const issues = validateViewPayload(payload);
  if (issues.length) {
    return {
      ok: false,
      error: `视图未通过校验：${issues.slice(0, 3).join('；')}`,
      data: { issues: issues.slice(0, 8) },
    };
  }

  return {
    ok: true,
    data: {
      recipe: recipe ?? 'custom',
      elements: Object.keys(payload.spec.elements).length,
      sources: Object.keys(resolved.state),
    },
    view: payload,
  };
}

async function handlePresentView(args: PresentViewArgs, ctx: ToolContext): Promise<ToolResult> {
  const action = args?.action ?? 'render';
  if (action === 'catalog') {
    return { ok: true, data: { catalog: CATALOG_PROMPT, recipes: RECIPES, elements: 0, sources: [] } };
  }
  if (action !== 'render') return { ok: false, error: `未知 action: ${String(action)}` };

  const resolved = resolveSources(ctx, args.sources);
  if (!resolved.ok) return { ok: false, error: resolved.error };

  const result = renderPayload(args, resolved.value);
  if (!result.ok && args.spec !== undefined && isRecipeId(args.recipe) && isRecord(args.data)) {
    const fallback = renderPayload({ ...args, spec: undefined }, resolved.value);
    if (fallback.ok) return fallback;
  }
  return result;
}

const presentViewDefinition: Omit<ToolDef, 'handler'> = {
  version: '1.0.0',
  name: 'present_view',
  description:
    '把结构化结果呈现为视图；比较/进度/时间线/文件改动/来源/表单优先；catalog 看 recipe，render 出视图；sources 传 tool_call_id，data 用 $state；每条消息≤1 个',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['render', 'catalog'] },
      recipe: {
        type: 'string',
        enum: RECIPES.map((item) => item.id),
      },
      sources: {
        type: 'object',
        description: 'key→tool_call_id 或 {name}；值用 $state 引用',
        additionalProperties: true,
      },
      data: {
        type: 'object',
        additionalProperties: true,
      },
      spec: {
        type: 'object',
        additionalProperties: true,
      },
      actions: {
        type: 'array',
        items: { type: 'object' },
      },
    },
    required: ['action'],
  },
  output: '{ok, data:{recipe,elements,sources,catalog?}, view?}',
  outputSchema: {
    type: 'object',
    properties: {
      recipe: { type: 'string' },
      elements: { type: 'integer' },
      sources: { type: 'array', items: { type: 'string' } },
      catalog: { type: 'string' },
    },
    additionalProperties: true,
  },
  permissions: [],
  risk: 'low',
  costHint: 'low',
  sideEffect: 'none',
  contentTrust: 'trusted',
  discovery: {
    onDemand: true,
    initial: false,
    keywords: [
      '视图',
      '卡片',
      '仪表盘',
      '对比',
      '时间线',
      '审阅',
      '图表',
      '来源',
      '表单',
      '工作台',
      '一屏',
      '面板',
      '健康度',
      '总览',
      '汇总',
      '复盘',
      '进度',
      '耗时',
      '趋势',
      '清单',
      '勾选',
      '差异',
      'present',
      'view',
      'dashboard',
      'visualize',
    ],
    capabilities: [
      {
        id: 'agent.present',
        name: '生成式视图',
        description: '把工具结果呈现为可读、可操作的视图，而不是重抄成一大段文字。',
        tools: ['present_view'],
        aliases: ['视图', '卡片', '仪表盘', '对比表', '时间线', '文件审阅', '来源列表', '澄清表单', 'present', 'view', 'dashboard'],
        outputs: ['view'],
        risk: 'low',
        sideEffect: 'none',
      },
    ],
  },
};

export function createPresentViewTool(resident = false): ToolDef {
  return {
    ...presentViewDefinition,
    discovery: resident ? { ...presentViewDefinition.discovery, onDemand: false, initial: true } : presentViewDefinition.discovery,
    handler: handlePresentView,
  };
}
