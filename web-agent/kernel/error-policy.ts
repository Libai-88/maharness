export type ErrorCategory = 'transient' | 'auth' | 'parameter' | 'business' | 'aborted' | 'unknown';
export interface ClassifiedError {
  category: ErrorCategory;
  code: string;
  retryable: boolean;
  retryDelayMs: number;
  message: string;
  cause: unknown;
}
export interface ErrorCorpusCase {
  message: string;
  expected: ErrorCategory;
  status?: number;
}
export interface ErrorCorpusScore {
  total: number;
  correct: number;
  macroF1: number;
  perCategory: Record<ErrorCategory, { precision: number; recall: number; f1: number }>;
}
type Classified = Pick<ClassifiedError, 'category' | 'code' | 'retryable' | 'retryDelayMs'>;
const TRANSIENT = (code: string, delayMs: number): Classified => ({ category: 'transient', code, retryable: true, retryDelayMs: delayMs });
const FIXED = (category: ErrorCategory, code: string): Classified => ({ category, code, retryable: false, retryDelayMs: 0 });

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '未知错误');
}
function statusOf(error: unknown): number | undefined {
  const s = (error as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : undefined;
}
function retryAfterOf(error: unknown): number | undefined {
  const ms = (error as { retryAfterMs?: unknown } | null)?.retryAfterMs;
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}
function isAbort(error: unknown): boolean {
  const name = error instanceof Error ? error.name : '';
  return (
    name === 'AbortError' ||
    /\bAbortError\b|\babort(ed)?\b|用户停止|已停止|signal aborted|This operation was aborted/i.test(messageOf(error))
  );
}

/** undici 的 `TypeError: fetch failed` 只有外层文案，真实断连原因藏在 `error.cause.code`。 */
function isNetworkTransient(error: unknown, message: string): boolean {
  const causeCode = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  const outerCode = (error as { code?: unknown }).code;
  const codes = [outerCode, causeCode].filter((v): v is string => typeof v === 'string').join(' ');
  const re =
    /fetch failed|UND_ERR_(SOCKET|HEADERS_TIMEOUT|CONNECT_TIMEOUT|BODY_TIMEOUT|CLIENT_DESTROYED)|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|other side closed|network\s*error|timeout|timed out|连接.*超时|连接.*断/i;
  return re.test(message) || re.test(codes);
}

function statusClassified(status: number, err: unknown): Classified {
  if (status === 401 || status === 403) return FIXED('auth', `HTTP_${status}`);
  if (status === 408 || status === 425 || status === 429 || status >= 500)
    return TRANSIENT(`HTTP_${status}`, retryAfterOf(err) ?? (status === 429 ? 2000 : 1200));
  if (status === 400 || status === 404 || status === 422) return FIXED('parameter', `HTTP_${status}`);
  return FIXED('unknown', `HTTP_${status}`);
}
function textClassified(message: string): Classified {
  if (
    /unauthorized|invalid api key|permission denied|access denied|not authorized|权限不足|没有权限|无权限|凭据无效|密钥无效/i.test(message)
  )
    return FIXED('auth', 'AUTH_REJECTED');
  if (/invalid|参数|参数错误|malformed|schema|tool.*not found|不存在.*工具/i.test(message)) return FIXED('parameter', 'INVALID_REQUEST');
  if (/拒绝|forbidden|不允许|业务失败|business.*reject|\brejected\b|quota exceeded|内容审核/i.test(message))
    return FIXED('business', 'BUSINESS_REJECTED');
  return FIXED('unknown', 'UNKNOWN');
}

/** 统一错误分类裁判。分类只依赖稳定状态码/错误信号，原始 cause 始终保留。 */
export function classifyError(error: unknown): ClassifiedError {
  const message = messageOf(error);
  const code = (error as { code?: string } | null)?.code;
  const status = statusOf(error);
  let out: Classified;
  if (code === 'REQUEST_TIMEOUT' || code === 'STREAM_INTERRUPTED') out = TRANSIENT(code, 1200);
  else if (code === 'OUTPUT_BLOCKED') out = FIXED('business', code);
  else if (isAbort(error)) out = FIXED('aborted', 'ABORTED');
  else if (status !== undefined) out = statusClassified(status, error);
  else if (isNetworkTransient(error, message)) out = TRANSIENT('NETWORK_TRANSIENT', 1200);
  else out = textClassified(message);
  return { ...out, message, cause: error };
}
export function shouldRetry(error: unknown, attempt: number, maxAttempts = 2): boolean {
  return attempt + 1 < maxAttempts && classifyError(error).retryable;
}

/** 固定错误语料的可复算指标，供质量门禁和后续回归报告使用。 */
export function scoreErrorCorpus(cases: ErrorCorpusCase[]): ErrorCorpusScore {
  const categories: ErrorCategory[] = ['transient', 'auth', 'parameter', 'business', 'aborted', 'unknown'];
  const counts = Object.fromEntries(categories.map((c) => [c, { tp: 0, fp: 0, fn: 0 }])) as Record<
    ErrorCategory,
    { tp: number; fp: number; fn: number }
  >;
  let correct = 0;
  for (const item of cases) {
    const err = Object.assign(new Error(item.message), item.status === undefined ? {} : { status: item.status });
    const predicted = classifyError(err).category;
    if (predicted === item.expected) {
      correct++;
      counts[item.expected].tp++;
    } else {
      counts[predicted].fp++;
      counts[item.expected].fn++;
    }
  }
  const perCategory = Object.fromEntries(
    categories.map((category) => {
      const { tp, fp, fn } = counts[category];
      const precision = tp + fp ? tp / (tp + fp) : 0;
      const recall = tp + fn ? tp / (tp + fn) : 0;
      const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
      return [category, { precision, recall, f1 }];
    }),
  ) as ErrorCorpusScore['perCategory'];
  const macroF1 = categories.reduce((s, c) => s + perCategory[c].f1, 0) / categories.length;
  return { total: cases.length, correct, macroF1, perCategory };
}
