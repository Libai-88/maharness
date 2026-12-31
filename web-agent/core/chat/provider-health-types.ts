/** 从原模块外迁的类型与常量声明（纯类型/数据模块，Wave 6.6 复杂度治理）。 */

interface ProviderHealth {
  /** 连续失败次数（成功后清零） */
  failures: number;
  /** 连续瞬时故障次数；认证/参数/业务故障不会污染熔断阈值。 */
  transientFailures?: number;
  /** 401/403：密钥无效/无权限——人工修复类故障 */
  authFailed: boolean;
  /** 最近一次错误摘要（截断） */
  lastError: string;
  lastErrorAt: number;
  /** 瞬时故障达到阈值后的熔断打开时刻；0/undefined 表示未熔断。 */
  circuitOpenedAt?: number;
  /** 本次熔断冷却结束时刻；仅用于诊断，不含凭据。 */
  circuitResetAt?: number;
}

interface ProviderCircuitConfig {
  threshold?: number;
  resetMs?: number;
}

const MAX_RETRY_AFTER_MS = 5 * 60_000;
export { MAX_RETRY_AFTER_MS };
export type { ProviderHealth, ProviderCircuitConfig };
