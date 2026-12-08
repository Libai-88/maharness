/**
 * 连续重复工具调用熔断：只拦「同工具、同参数、同结果」的原地打转。
 *
 * 不是任务级 token/时间预算：结果发生变化（正常轮询）或调用发生变化时立即重置计数。
 * 阈值来自 agent.maxRepeatedToolCalls，默认 3，0 关闭。
 */
export const DEFAULT_MAX_REPEATED_TOOL_CALLS = 3;

/** 只依赖熔断所需的最小结果面，避免把整份 SDK 契约拖进 core。 */
export interface ToolLoopResult {
  ok?: boolean;
  code?: string;
  error?: string;
  data?: unknown;
  failure?: { code?: string; retryable?: boolean; outcome?: string };
}

/** 稳定序列化：对象键排序，避免同一参数因键顺序不同而漏判。 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? String(value);
}

export class ToolLoopBreaker {
  readonly max: number;
  private lastSignature = '';
  private repeats = 0;
  tripped = false;
  message = '';

  constructor(max = DEFAULT_MAX_REPEATED_TOOL_CALLS) {
    this.max = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : DEFAULT_MAX_REPEATED_TOOL_CALLS;
  }

  /** 每次工具结果落库前调用；达到阈值后保持 tripped，直到本次 run 结束。 */
  observe(name: string, args: unknown, result: ToolLoopResult): void {
    if (this.max <= 0 || this.tripped) return;
    const signature = `${name}\0${canonical(args)}\0${canonical(result)}`;
    if (signature === this.lastSignature) this.repeats += 1;
    else {
      this.lastSignature = signature;
      this.repeats = 1;
    }
    if (this.repeats < this.max) return;
    this.tripped = true;
    this.message = `连续 ${this.max} 次调用 ${name}，参数与结果完全相同，已熔断以避免原地打转；请改变策略或说明为何无法继续。`;
  }

  /** 既保留原有「结果未知」终止语义，也接收本熔断。 */
  shouldStop(result: ToolLoopResult): boolean {
    return this.tripped || result.failure?.outcome === 'unknown';
  }

  errorText(result: ToolLoopResult): string {
    return this.tripped ? this.message : (result.error ?? '操作结果未知，请核对外部状态后再继续');
  }

  get stopKind(): 'policy' | 'tool-loop' {
    return this.tripped ? 'tool-loop' : 'policy';
  }

  get stopCode(): 'REPEATED_TOOL_CALL' | undefined {
    return this.tripped ? 'REPEATED_TOOL_CALL' : undefined;
  }
}
