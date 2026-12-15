/**
 * 模型面档位（harness profile）。
 *
 * 只决定「模型看到什么、能跑多久」，不改变审批、沙箱、插件、断点这些安全与工程边界。
 * 默认 guided 必须保持原行为；freehand 是显式实验档，用来对齐 Microsoft FreeHand
 * 「一个 shell、少提示、长任务」的模型面，不替代生产默认。
 */
import type { AgentMode, ResolvedAgentMode } from './mode-policy';
import { modeOfRecord } from './mode-policy';

type ProfileRun = {
  harnessProfile?: 'guided' | 'freehand';
  agentMode?: AgentMode;
  modeSnapshot?: ResolvedAgentMode;
  maxTurns?: number;
  runId?: string;
  messages?: { length: number };
};
type ConfigSource = { get<T>(key: string, fallback?: T): T };

export type HarnessProfileId = 'guided' | 'freehand';
export type HistoryEditMode = 'off' | 'on' | 'lazy';

/** 会话起始消息数达到该值才挂 history_edit；避免短任务首轮多一个工具。 */
export const LAZY_HISTORY_EDIT_AT = 6;

export type HarnessProfile = {
  id: HarnessProfileId;
  /** 未显式传 maxTurns 时的默认轮数；不是任务 deadline。 */
  maxTurns: number;
  /** auto = 按需工具目录；none = 直接暴露已挂载工具，不注入 discover/enable/release。 */
  toolCatalog: 'auto' | 'none';
  /** off / on / lazy：lazy 只在会话已有一定历史时挂载 history_edit。 */
  historyEdit: HistoryEditMode;
  /** lazy 的挂载阈值（消息条数）；缺省用 LAZY_HISTORY_EDIT_AT。 */
  historyEditAt?: number;
  /** threshold = 到预算就摘要；model = 只在窗口边缘/ provider overflow 时做 last-resort fallback。 */
  contextPolicy: 'threshold' | 'model';
  /** always = 首轮就给 recall_tool_result；lazy = 仅在结果被截断后按需挂载。 */
  resultTool: 'always' | 'lazy';
  /** 是否默认在每轮尾部回填 meter（运行时事实）。 */
  meter: boolean;
};

export const HARNESS_PROFILES: Record<HarnessProfileId, HarnessProfile> = {
  guided: {
    id: 'guided',
    maxTurns: 30,
    toolCatalog: 'auto',
    historyEdit: 'off',
    contextPolicy: 'threshold',
    resultTool: 'always',
    meter: false,
  },
  freehand: {
    id: 'freehand',
    maxTurns: 200,
    toolCatalog: 'none',
    historyEdit: 'lazy',
    historyEditAt: 2,
    contextPolicy: 'model',
    resultTool: 'lazy',
    meter: true,
  },
};

/** Freehand 的最小运行时说明：只讲循环、shell 和交付边界，不注入 persona/规则。 */
export function freehandSystemPrompt(shell = 'powershell_execute'): string {
  return [
    '你是一个编码 agent。运行在一个最小框架里：一个循环把对话发给你，执行你调用的工具，并把结果追加回来。其他决策由你负责。',
    `可用工具：${shell}。工作目录是沙箱根；命令可设置 timeoutSec（默认 120 秒，最大 3600 秒）。`,
    '长任务不要同步等待：用 Start-Process 把输出重定向到日志并拿到进程 ID，再用 shell 轮询日志；需要更长同步超时由用户配置 powershell.maxTimeoutSec。',
    '工具调用必须走原生 tool_call 协议；不要把 tool_calls 写进正文 JSON。',
    '上下文较长时可用 history_edit 管理：replace 改正文、forget/summarize 压缩、drop 删除、restore 恢复；优先保留验证证据。',
    '任务完成后不要调用工具，直接回复产物位置和验证结果；不要声称没有实际发生的执行或检查。',
  ].join('\n');
}

/** 极简模式与旧 freehand 共用同一段提示；保留新名字便于模式系统引用。 */
export const minimalSystemPrompt = freehandSystemPrompt;

/** 未知/缺省一律回落到 guided，避免配置拼写错误把生产切到实验档。 */
export function resolveHarnessProfile(id?: string | null): HarnessProfile {
  return id === 'freehand' ? HARNESS_PROFILES.freehand : HARNESS_PROFILES.guided;
}

/** 把 profile/配置/显式参数合成 run 的默认面；分支留在小函数里，主循环不膨胀。 */
export function profileSettings(
  opts: ProfileRun,
  config: ConfigSource,
): { maxTurns: number; historyEdit: boolean; useCatalog: boolean; meterForce: boolean | undefined } {
  const mode = modeOfRecord(opts);
  const configuredEdit = config.get<boolean>('agent.historyEdit');
  const editMode = configuredEdit === true ? 'on' : configuredEdit === false ? 'off' : mode.surface.historyEdit;
  const historyEditAt = mode.surface.profile === 'minimal' ? 2 : LAZY_HISTORY_EDIT_AT;
  const fallbackTurns = config.get<number>('agent.maxTurns');
  return {
    maxTurns: opts.maxTurns ?? fallbackTurns ?? mode.budget.maxTurns,
    historyEdit: editMode === 'on' || (editMode === 'lazy' && (opts.messages?.length ?? 0) >= historyEditAt),
    useCatalog: Boolean(opts.runId) && mode.surface.toolCatalog !== 'none',
    meterForce: mode.surface.meter ? true : undefined,
  };
}
