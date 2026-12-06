/**
 * 模型面档位（harness profile）。
 *
 * 只决定「模型看到什么、能跑多久」，不改变审批、沙箱、插件、断点这些安全与工程边界。
 * 默认 guided 必须保持原行为；freehand 是显式实验档，用来对齐 Microsoft FreeHand
 * 「一个 shell、少提示、长任务」的模型面，不替代生产默认。
 */
type ProfileRun = { harnessProfile?: 'guided' | 'freehand'; maxTurns?: number; runId?: string };
type ConfigSource = { get<T>(key: string, fallback?: T): T };

export type HarnessProfileId = 'guided' | 'freehand';

export type HarnessProfile = {
  id: HarnessProfileId;
  /** 未显式传 maxTurns 时的默认轮数；不是任务 deadline。 */
  maxTurns: number;
  /** auto = 按需工具目录；none = 直接暴露已挂载工具，不注入 discover/enable/release。 */
  toolCatalog: 'auto' | 'none';
  /** 是否默认挂载 history_edit（模型自管上下文）。 */
  historyEdit: boolean;
  /** 是否默认在每轮尾部回填 meter（运行时事实）。 */
  meter: boolean;
};

export const HARNESS_PROFILES: Record<HarnessProfileId, HarnessProfile> = {
  guided: { id: 'guided', maxTurns: 30, toolCatalog: 'auto', historyEdit: false, meter: false },
  freehand: { id: 'freehand', maxTurns: 200, toolCatalog: 'none', historyEdit: true, meter: true },
};

/** 未知/缺省一律回落到 guided，避免配置拼写错误把生产切到实验档。 */
export function resolveHarnessProfile(id?: string | null): HarnessProfile {
  return id === 'freehand' ? HARNESS_PROFILES.freehand : HARNESS_PROFILES.guided;
}

/** 把 profile/配置/显式参数合成 run 的默认面；分支留在小函数里，主循环不膨胀。 */
export function profileSettings(
  opts: ProfileRun,
  config: ConfigSource,
): { maxTurns: number; historyEdit: boolean; useCatalog: boolean; meterForce: boolean | undefined } {
  const profile = resolveHarnessProfile(opts.harnessProfile);
  return {
    maxTurns: opts.maxTurns ?? config.get<number>('agent.maxTurns') ?? profile.maxTurns,
    historyEdit: config.get<boolean>('agent.historyEdit') ?? profile.historyEdit,
    useCatalog: Boolean(opts.runId) && profile.toolCatalog !== 'none',
    meterForce: profile.meter ? true : undefined,
  };
}
