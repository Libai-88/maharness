/**
 * server/routes/config-l3.ts —— 设置页 L3 prompt 缓存策略的读取与 PATCH 校验落库。
 * 从 routes/config.ts 抽出，保持路由文件复杂度基线。
 */
export interface ConfigGetter {
  get<T>(key: string, fallback?: T): T;
}

type Persist = (key: string, value: unknown) => void;
type BoundedNumber = (value: unknown, name: string, min: number, max: number, integer?: boolean) => number;

const POLICIES = ['off', 'economy', 'auto', 'aggressive'];
const TTLS = ['5m', '30m', '1h', '12h'];

/** GET /api/config：读取 cache.l3 策略块（未配置时给安全默认值）。 */
export function readCacheL3Config(config: ConfigGetter): {
  policy: string;
  longTtl: boolean;
  retention: boolean;
  gpt56Explicit: boolean;
  explicitResources: boolean;
  defaultTtl: string | null;
  maxWritePremiumUsd: number | null;
} {
  return {
    policy: config.get<string>('cache.l3.policy', 'auto'),
    longTtl: config.get<boolean>('cache.l3.longTtl', false),
    retention: config.get<boolean>('cache.l3.retention', false),
    gpt56Explicit: config.get<boolean>('cache.l3.gpt56Explicit', false),
    explicitResources: config.get<boolean>('cache.l3.explicitResources', false),
    defaultTtl: config.get<string | null>('cache.l3.defaultTtl', null),
    maxWritePremiumUsd: config.get<number | null>('cache.l3.maxWritePremiumUsd', null),
  };
}

function persistL3Policy(l3: Record<string, unknown>, persist: Persist): void {
  if (l3.policy !== undefined) {
    if (!POLICIES.includes(String(l3.policy))) throw new Error('cache.l3.policy 非法');
    persist('cache.l3.policy', String(l3.policy));
  }
  if (l3.longTtl !== undefined) persist('cache.l3.longTtl', Boolean(l3.longTtl));
  if (l3.retention !== undefined) persist('cache.l3.retention', Boolean(l3.retention));
  if (l3.gpt56Explicit !== undefined) persist('cache.l3.gpt56Explicit', Boolean(l3.gpt56Explicit));
  if (l3.explicitResources !== undefined) persist('cache.l3.explicitResources', Boolean(l3.explicitResources));
}

function persistL3Ttl(l3: Record<string, unknown>, persist: Persist, bound: BoundedNumber): void {
  if (l3.defaultTtl === null) {
    persist('cache.l3.defaultTtl', null);
  } else if (l3.defaultTtl !== undefined) {
    if (!TTLS.includes(String(l3.defaultTtl))) throw new Error('cache.l3.defaultTtl 非法');
    persist('cache.l3.defaultTtl', String(l3.defaultTtl));
  }
  if (l3.maxWritePremiumUsd === null) persist('cache.l3.maxWritePremiumUsd', null);
  else if (l3.maxWritePremiumUsd !== undefined) {
    persist('cache.l3.maxWritePremiumUsd', bound(l3.maxWritePremiumUsd, 'cache.l3.maxWritePremiumUsd', 0, 100));
  }
}

/** PATCH /api/config：校验并登记 cache.l3 的合法字段变更。 */
export function persistCacheL3(raw: unknown, persist: Persist, bound: BoundedNumber): void {
  if (raw === undefined) return;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('cache.l3 须为对象');
  const l3 = raw as Record<string, unknown>;
  persistL3Policy(l3, persist);
  persistL3Ttl(l3, persist, bound);
}
