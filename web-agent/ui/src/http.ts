// ui/src/http.ts —— 带本机凭据的 fetch 封装（从 api.ts 拆出，便于分页模块复用且不成环）。
const TOKEN_KEY = 'maharness-api-token';
const TENANT_KEY = 'maharness-tenant';

/**
 * 为什么 token 存在浏览器 localStorage、而**不是**由服务端下发：
 * 本服务只监听 127.0.0.1，浏览器相对其它本机进程**没有任何额外特权**——
 * 页面能读到的任何 HTTP 通道（GET /api/bootstrap、注入 index.html 的脚本变量）
 * 本机进程同样读得到。所以「服务端把 token 交给前端」等于「token 对攻击者公开」，
 * 这道门会退化成装饰。唯一有意义的来源是**人**把它录进来（设置页一次），
 * 之后它只存在于浏览器 profile 里。
 *
 * 诚实边界：它挡的是"无意图的本机进程"（其它工具/脚本/端口扫描/被注入的插件）
 * 一次 HTTP 调用就批准危险命令、切沙箱根、注入 allow 策略；挡不住同用户身份的
 * 恶意代码（它本就能直接改 data/ 下的文件）。真正的隔离边界是 OS 用户与文件权限。
 */
export function getMutationToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setMutationToken(token: string): void {
  try {
    if (token.trim()) localStorage.setItem(TOKEN_KEY, token.trim());
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* 存不上（隐私模式等）就算了：门会退回未授权态，比假装安全诚实 */
  }
}

export function getTenantId(): string {
  try {
    return localStorage.getItem(TENANT_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setTenantId(tenantId: string): void {
  try {
    if (tenantId.trim()) localStorage.setItem(TENANT_KEY, tenantId.trim());
    else localStorage.removeItem(TENANT_KEY);
  } catch {
    /* 存不上则使用服务端默认租户 */
  }
}

/** 变更类方法始终带凭据头。trusted/remote 部署模式下服务端对 GET/SSE 也强制校验，
 *  GET 401 时会触发 401 分支的重试逻辑（补带头重放一次）。 */
const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const TOKEN_HEADER = 'x-maharness-token';
const DEFAULT_GET_TIMEOUT_MS = 15_000;
const DEFAULT_MUTATION_TIMEOUT_MS = 60_000;

export type ApiOptions = RequestInit & { timeoutMs?: number };

/** 超时文案要区分“没提交”和“可能已提交”：变更请求不能鼓励用户直接重复点 */
function timeoutMessage(limit: number, read: boolean): string {
  const seconds = Math.round(limit / 1000);
  if (read) return `请求超时（${seconds} 秒）：服务可能正忙，请稍后重试`;
  return `请求超时（${seconds} 秒）：这次操作可能已经提交，请先刷新确认，再决定是否重试`;
}

function readMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD';
}
export function authHeaders(method?: string): Record<string, string> {
  const t = getMutationToken();
  const headers: Record<string, string> = {};
  const tenant = getTenantId();
  if (tenant) headers['x-maharness-tenant'] = tenant;
  if (!t) return headers;
  const m = String(method ?? 'GET').toUpperCase();
  // 变更类始终带；GET/HEAD 也带（local 模式服务端忽略该头，trusted/remote 必需）
  if (MUTATING_METHODS.has(m) || m === 'GET' || m === 'HEAD') headers[TOKEN_HEADER] = t;
  return headers;
}

export async function api<T>(url: string, opts?: ApiOptions): Promise<T> {
  const { timeoutMs, signal, ...init } = opts ?? {};
  const method = String(init.method ?? 'GET').toUpperCase();
  const read = readMethod(method);
  const limit = timeoutMs ?? (read ? DEFAULT_GET_TIMEOUT_MS : DEFAULT_MUTATION_TIMEOUT_MS);
  const controller = new AbortController();
  let timedOut = false;
  const timer =
    limit > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, limit)
      : undefined;
  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(init.method),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (res.status === 401 && !getMutationToken()) {
      throw new Error('本部署模式要求 API 凭据：请在 设置 → 高级 → 安全 录入服务端 MAHARNESS_API_TOKEN 的值');
    }
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      const msg: string = body?.error ?? `HTTP ${res.status}`;
      // 401 要说清下一步做什么：不是"再试一次"，而是"把服务端设的那个值录进来"
      if (res.status === 401 && !/设置/.test(msg)) {
        throw new Error(`${msg}（若服务端已启用 MAHARNESS_API_TOKEN，请在 设置 → 高级 里录入同一个 token）`);
      }
      throw Object.assign(new Error(msg), { code: body?.code, detail: body });
    }
    return res.json() as Promise<T>;
  } catch (error) {
    if (timedOut) {
      throw Object.assign(new Error(timeoutMessage(limit, read)), {
        code: 'REQUEST_TIMEOUT',
        detail: { timeoutMs: limit, method },
      });
    }
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/** 明确知道会慢的接口（模型探测、技能导入等）：统一给 120 秒，避免默认 15/60 秒误杀。 */
export const apiLong = <T>(url: string, opts: Omit<ApiOptions, 'timeoutMs'> = {}): Promise<T> =>
  api<T>(url, { ...opts, timeoutMs: 120_000 });
