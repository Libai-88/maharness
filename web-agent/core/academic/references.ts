import { fetchDoc } from '../search';
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { citationInputError, compareCitation, normalizeDoi, normalizeRecord, bibtex, type Citation, type Reference } from './citation';
export { compareCitation, normalizeDoi, bibtex, type Citation, type Reference } from './citation';
export type MetadataFetcher = (
  url: string,
  signal?: AbortSignal,
  maxBytes?: number,
  deps?: object,
  accept?: string,
) => Promise<{ body: string; finalUrl: string; contentType?: string }>;
const fetchMetadata: MetadataFetcher = fetchDoc;
const limitation = '仅核验注册题录，不代表论文结论或全文已经核验';
function responseJson(response: Awaited<ReturnType<MetadataFetcher>>): unknown {
  if (response.contentType && !/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(response.contentType))
    throw Object.assign(new Error('题录服务返回了非 JSON 响应'), { code: 'invalid_response' });
  try {
    return JSON.parse(response.body);
  } catch {
    throw Object.assign(new Error('题录服务返回了无效 JSON'), { code: 'invalid_response' });
  }
}
function failureReason(error: unknown): string {
  const value = error as { status?: number; code?: string; name?: string } | undefined;
  const message = String(error);
  if (value?.code === 'invalid_response' || value?.code === 'invalid_input') return value.code;
  const status = value?.status ?? Number(/(?:HTTP\s+|^Error:\s*)(\d{3})\b/i.exec(message)?.[1]);
  if (status === 404) return 'not_found';
  if (status === 429 || /限流/.test(message)) return 'rate_limited';
  if (status === 408) return 'timeout';
  if (status >= 400 && status <= 499) return 'request_rejected';
  if (status >= 500 && status <= 599) return 'service_unavailable';
  if (value?.name === 'TimeoutError' || /timed?\s*out|timeout|超时/i.test(message)) return 'timeout';
  return 'service_unavailable';
}
function retryDelayMs(error: unknown): number {
  const header = (error as { retryAfter?: string } | null)?.retryAfter?.trim();
  if (!header) return 1200;
  const delay = /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(delay) ? Math.min(300_000, Math.max(0, Math.round(delay))) : 1200;
}
export async function searchPapers(query: string, limit = 5, signal?: AbortSignal, fetcher = fetchMetadata): Promise<Reference[]> {
  signal?.throwIfAborted();
  if (typeof query !== 'string' || !query.trim() || query.length > 2000 || !Number.isInteger(limit) || limit < 1 || limit > 10)
    throw Object.assign(new Error('检索词应为 1–2000 字符，数量为 1–10'), { code: 'invalid_input' });
  const source = `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(query)}&rows=${limit}`;
  const response = await fetcher(source, signal, 2_000_000, {}, 'application/json');
  signal?.throwIfAborted();
  const data = responseJson(response) as { message?: { items?: unknown[] } } | null;
  if (!Array.isArray(data?.message?.items)) throw Object.assign(new Error('题录服务未返回可识别的结果'), { code: 'invalid_response' });
  const records = data.message.items.map((item) => normalizeRecord(item, response.finalUrl));
  if (records.some((record) => !record.title)) throw Object.assign(new Error('检索结果缺少标题'), { code: 'invalid_response' });
  return records.slice(0, limit);
}
export async function verifyCitation(input: Citation, signal?: AbortSignal, fetcher = fetchMetadata) {
  signal?.throwIfAborted();
  const receipt = { supplied: input ?? null, retrievedAt: new Date().toISOString(), limitation };
  const invalid = citationInputError(input);
  if (invalid) return { ...receipt, status: 'unverified', reasonCode: 'invalid_input', reason: invalid };
  if (!input.doi)
    return { ...receipt, status: 'unverified', reasonCode: 'missing_doi', reason: '未提供 DOI；请检索候选并由用户选择，不能自动认定' };
  let doi: string;
  try {
    doi = normalizeDoi(input.doi);
  } catch {
    return { ...receipt, status: 'unverified', reasonCode: 'invalid_input', reason: 'DOI 格式无效' };
  }
  const source = `https://doi.org/${encodeURIComponent(doi).replace(/%2F/gi, '/')}`;
  try {
    const response = await fetcher(source, signal, 1_000_000, {}, 'application/vnd.citationstyles.csl+json');
    signal?.throwIfAborted();
    const record = normalizeRecord(responseJson(response), response.finalUrl);
    if (!record.doi || record.doi !== doi)
      return { ...receipt, source, status: 'unverified', reasonCode: 'doi_mismatch', reason: '服务返回的 DOI 缺失或与请求不一致' };
    return { ...receipt, source: record.source, normalizedDoi: doi, ...compareCitation(input, record), record, bibtex: bibtex(record) };
  } catch (error) {
    signal?.throwIfAborted();
    const reasonCode = failureReason(error);
    return {
      ...receipt,
      source,
      status: 'unverified',
      reasonCode,
      reason: error instanceof Error ? error.message : String(error),
      retryable: ['rate_limited', 'timeout', 'service_unavailable'].includes(reasonCode),
      retryDelayMs: retryDelayMs(error),
    };
  }
}
interface ProofData {
  status?: unknown;
  normalizedDoi?: unknown;
  reasonCode?: unknown;
  fields?: unknown;
}
function proofValueOf(data: unknown): Record<string, unknown> {
  const proof = (data ?? {}) as ProofData;
  const fields = Array.isArray(proof.fields) ? proof.fields : [];
  const names = (status: string) =>
    fields.flatMap((field) => {
      const item = field as { field?: unknown; status?: unknown };
      return item.status === status && typeof item.field === 'string' ? [item.field] : [];
    });
  const differentFields = names('different');
  const unavailableFields = names('unavailable');
  const doi = typeof proof.normalizedDoi === 'string' ? proof.normalizedDoi : undefined;
  return {
    status: typeof proof.status === 'string' ? proof.status : 'unverified',
    ...(doi ? { doi } : {}),
    ...(typeof proof.reasonCode === 'string' ? { reasonCode: proof.reasonCode } : {}),
    ...(differentFields.length ? { differentFields } : {}),
    ...(unavailableFields.length ? { unavailableFields } : {}),
  };
}
function referenceEvidence(data: unknown) {
  const value = proofValueOf(data);
  const status = String(value.status);
  const doi = typeof value.doi === 'string' ? value.doi : undefined;
  const stage =
    status === 'matched'
      ? '题录核验通过'
      : status === 'differences_found'
        ? '题录核验发现差异'
        : status === 'incomplete'
          ? '题录核验信息不全'
          : '题录未核验';
  return {
    kind: 'content' as const,
    label: `${stage}${doi ? ` ${doi}` : ''}`,
    ...(doi ? { ref: `https://doi.org/${doi}` } : {}),
    value,
  };
}
function registerSearchTool(ctx: PluginContext, fetcher: MetadataFetcher, lifetime: AbortSignal) {
  ctx.register({
    kind: 'tool',
    tool: {
      name: 'search_papers',
      version: '1.1.0',
      permissions: ['network'],
      sideEffect: 'read',
      idempotent: true,
      retry: { maxAttempts: 2 },
      risk: 'low',
      contentTrust: 'untrusted',
      timeoutMs: 30_000,
      description: '用 Crossref 检索候选题录，保留来源、查询时间和实际证据范围。候选与摘要须继续核对，不能认定已核验全文。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', minLength: 1, maxLength: 2000 }, limit: { type: 'integer', minimum: 1, maximum: 10 } },
        required: ['query'],
      },
      outputSchema: { type: 'object', required: ['results'], properties: { results: { type: 'array' }, limitation: { type: 'string' } } },
      async handler(args: { query: string; limit?: number }, tctx: ToolContext) {
        const signal = tctx.signal ? AbortSignal.any([lifetime, tctx.signal]) : lifetime;
        try {
          const results = await searchPapers(args?.query, args?.limit, signal, fetcher);
          return {
            ok: true,
            data: {
              results,
              limitation: '检索候选；只有摘要时仅能基于摘要判断',
            },
            evidence: [
              {
                kind: 'content' as const,
                label: `Crossref 检索候选 ${results.length} 条`,
                value: { count: results.length, source: 'crossref' },
              },
            ],
          };
        } catch (error) {
          signal.throwIfAborted();
          const reasonCode = failureReason(error);
          return {
            ok: false,
            error: String(error),
            failure: {
              code: reasonCode,
              retryable: ['rate_limited', 'timeout', 'service_unavailable'].includes(reasonCode),
              retryDelayMs: retryDelayMs(error),
              outcome: 'not_started',
            },
            data: { reasonCode, query: args?.query, retrievedAt: new Date().toISOString() },
          };
        }
      },
    },
  });
}
function registerVerifyTool(ctx: PluginContext, fetcher: MetadataFetcher, lifetime: AbortSignal) {
  ctx.register({
    kind: 'tool',
    tool: {
      name: 'verify_reference',
      version: '1.1.0',
      permissions: ['network'],
      sideEffect: 'read',
      idempotent: true,
      retry: { maxAttempts: 2 },
      risk: 'low',
      contentTrust: 'untrusted',
      timeoutMs: 30_000,
      description:
        '按 DOI 核对题录。传入用户提供的全部 title、authors、year、journal 原值，保留待核验错误值。matched 仅覆盖 fields 列出的字段；检查 supplied 是否完整后再引用逐字段结果。返回原值、登记值、出版年份来源及未核验原因；正文结论需另查原文。',
      parameters: {
        type: 'object',
        properties: {
          doi: { type: 'string', minLength: 1, maxLength: 2000 },
          title: { type: 'string', minLength: 1, maxLength: 2000 },
          authors: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 500 } },
          year: { type: 'integer', minimum: 1, maximum: 9999 },
          journal: { type: 'string', minLength: 1, maxLength: 2000 },
        },
      },
      outputSchema: {
        type: 'object',
        required: ['status', 'supplied', 'retrievedAt'],
        properties: {
          status: { type: 'string' },
          supplied: {},
          fields: { type: 'array' },
          record: { type: 'object' },
          source: { type: 'string' },
          retrievedAt: { type: 'string' },
          reason: { type: 'string' },
          reasonCode: { type: 'string' },
          bibtex: { type: 'string' },
        },
      },
      async handler(args: Citation, tctx: ToolContext) {
        const signal = tctx.signal ? AbortSignal.any([lifetime, tctx.signal]) : lifetime;
        const data = await verifyCitation(args, signal, fetcher);
        const evidence = [referenceEvidence(data)];
        if ('retryable' in data && data.retryable)
          return {
            ok: false,
            error: data.reason,
            data,
            evidence,
            failure: { code: data.reasonCode, retryable: true, retryDelayMs: data.retryDelayMs, outcome: 'not_started' },
          };
        return { ok: true, data, evidence };
      },
    },
  });
}
export function registerReferenceTools(ctx: PluginContext, fetcher = fetchMetadata) {
  const lifetime = new AbortController();
  ctx.resources?.defer(() => lifetime.abort(new Error('学术插件已停止')));
  registerSearchTool(ctx, fetcher, lifetime.signal);
  registerVerifyTool(ctx, fetcher, lifetime.signal);
}
