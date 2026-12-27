/**
 * agent-run-helpers.ts —— AgentRunner.run 的纯函数辅助（工具面组装、目录同步、尾部上下文记忆化）。
 */
import { createToolCatalog, refreshToolCatalog, toolCatalogBudget, toolSideEffectLabel } from './agent-runtime';
import { withHistoryEdit } from './history-edit';
import { historyTools } from './history-tools';
import { createResultTool, isResultTool } from './result-tool';
import { resolveHarnessProfile } from './profile';
import { filterEnabledTools } from './tool-governance';
import type { RunStats } from './agent-support';
import type { KernelLike, LLMMessage, RunOptions, ToolDef } from '../../kernel/plugin-api';

/** run 收尾摘要累加器（自进化的事实源：哪个工具反复失败、用户强调过什么）。 */
export function createRunAccounting(opts: RunOptions): {
  runStats: RunStats;
  noteToolCall: (name: string, ok: boolean, governed?: boolean) => void;
} {
  const runStats: RunStats = {
    toolCalls: 0,
    toolFailures: 0,
    denied: 0,
    failedTools: {},
    toolResults: (opts.restoredToolResults ?? []).map((result) => ({ ...result })),
  };
  const noteToolCall = (name: string, ok: boolean, governed = false) => {
    runStats.toolCalls++;
    if (governed) {
      runStats.denied++;
      return;
    }
    if (!ok) {
      runStats.toolFailures++;
      runStats.failedTools[name] = (runStats.failedTools[name] ?? 0) + 1;
    }
  };
  return { runStats, noteToolCall };
}

/** 工具标签只描述安全边界与输出格式，避免把插件内部实现塞进模型上下文。 */
function toolTags(t: ToolDef): string[] {
  const tags: string[] = [];
  if (t.risk) tags.push(`风险:${t.risk}`);
  if (t.sideEffect) tags.push(`副作用:${toolSideEffectLabel(t)}`);
  if (t.approval) tags.push(t.assessApproval ? '按参数判定是否审批' : '需审批');
  if (t.limits) tags.push(t.limits);
  return tags;
}

/** 能力发现：给 LLM 看的工具描述只附加安全边界与输出格式，保留原生描述的信噪比。 */
export function annotateToolDef(t: ToolDef): ToolDef {
  const readOnly = t.sideEffect === 'read' || t.sideEffect === 'none';
  const inferred = readOnly && t.idempotent === undefined ? { idempotent: true, retry: t.retry ?? { maxAttempts: 2, backoffMs: 300 } } : {};
  const base = { ...t, ...inferred };
  if (!t.risk && !t.costHint && !t.approval && !t.limits && !t.output && !t.sideEffect) return base;
  const tags = toolTags(t);
  const head = tags.length ? `【${tags.join('|')}】` : '';
  const tail = t.output ? `\n输出格式: ${t.output}` : '';
  return { ...base, description: `${head}${t.description}${tail}` };
}

/** 组装本轮工具面：授权工具 + history_edit + recall + 历史归档，再按目录预算收口。 */
export function assembleRunTools(
  kernel: KernelLike,
  opts: RunOptions,
  history: LLMMessage[],
  historyEdit: boolean,
  useCatalog: boolean,
  contextWindow: number,
): { availableTools: ToolDef[]; toolDefs: ToolDef[]; pendingResultTool?: ToolDef } {
  const tools =
    typeof kernel.plugins.tools === 'function' ? kernel.plugins.tools() : kernel.plugins.capabilities('tool').map((c) => c.tool);
  const availableTools = withHistoryEdit(filterEnabledTools(opts.tools ?? tools), history, historyEdit);
  const existingReader = availableTools.find((tool) => tool.name === 'recall_tool_result');
  if (existingReader && !isResultTool(existingReader)) throw new Error('TOOL_DEFINITION_CONFLICT: recall_tool_result');
  let pendingResultTool: ToolDef | undefined;
  if (!existingReader) {
    // freehand 首轮只给 shell；长结果被截断后才挂 recall，避免首轮多一份 schema。
    if (resolveHarnessProfile(opts.harnessProfile).resultTool === 'lazy') pendingResultTool = createResultTool();
    else availableTools.push(createResultTool());
  }
  for (const tool of opts.historyArchive ? historyTools(opts.historyArchive) : []) {
    if (availableTools.some((existing) => existing.name === tool.name)) throw new Error(`TOOL_DEFINITION_CONFLICT: ${tool.name}`);
    availableTools.push(tool);
  }
  const toolDefs = useCatalog
    ? createToolCatalog(
        availableTools.map(annotateToolDef),
        opts.restoredEnabledTools ?? [],
        toolCatalogBudget(contextWindow),
        opts.restoredReleasedTools,
      )
    : availableTools.map(annotateToolDef);
  return { availableTools, toolDefs, ...(pendingResultTool ? { pendingResultTool } : {}) };
}

/** 工具目录冻结同步：只在能力 revision 或授权集合签名变化时刷新目录状态，不改写 payload。 */
export function createCatalogSync(
  opts: RunOptions,
  availableTools: ToolDef[],
  useCatalog: boolean,
  contextWindow: number,
): { refresh: (toolDefs: ToolDef[], turn: number) => void } {
  const authorized = () => {
    const fresh = filterEnabledTools(opts.resolveTools?.() ?? []);
    const staticTools = availableTools.filter((tool) => ['recall_tool_result', 'search_history', 'read_history'].includes(tool.name));
    return [...fresh, ...staticTools.filter((tool) => !fresh.some((item) => item.name === tool.name))].map(annotateToolDef);
  };
  const signatureOf = (tools: ToolDef[]) =>
    tools.map((tool) => `${tool.name}:${tool.version}:${tool.description}:${JSON.stringify(tool.parameters)}`).join('\n');
  let catalogRevision = opts.capabilityRevision?.();
  let catalogSignature = useCatalog && opts.resolveTools ? signatureOf(authorized()) : '';
  return {
    refresh(toolDefs, turn) {
      if (!useCatalog || !opts.resolveTools || turn === 0) return;
      const revision = opts.capabilityRevision?.();
      const fresh = authorized();
      const signature = signatureOf(fresh);
      if (revision !== catalogRevision || signature !== catalogSignature) {
        refreshToolCatalog(toolDefs, fresh, toolCatalogBudget(contextWindow));
        catalogRevision = revision;
        catalogSignature = signature;
      }
    },
  };
}

/** 同一轮内预算估算、上下文阈值与发送序列共用同一份尾部临时上下文（避免时钟抖动/重复求值）。 */
export function createEphemeralMemo(opts: RunOptions): RunOptions {
  const ephemeralContext = opts.ephemeralContext;
  if (!ephemeralContext) return opts;
  let key = '';
  let value: LLMMessage[] = [];
  return {
    ...opts,
    ephemeralContext: (ctx) => {
      const nextKey = `${ctx.turn}|${ctx.activeTools.join('\u0000')}|${ctx.history.length}`;
      if (nextKey !== key) {
        key = nextKey;
        value = ephemeralContext(ctx);
      }
      return value;
    },
  };
}
