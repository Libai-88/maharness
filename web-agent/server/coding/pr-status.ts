// server/coding/pr-status.ts —— GitHub PR 状态查询与同步（只读 REST，token 不落库、不进错误消息）。
import { parseGitHubRemote } from './github';

export interface PullRequestStatusResult {
  found: boolean;
  number?: number;
  title?: string;
  state?: string;
  draft?: boolean;
  merged?: boolean;
  mergeable?: boolean | null;
  mergeableState?: string;
  url?: string;
  headSha?: string;
  baseRef?: string;
  updatedAt?: string;
}

export interface FetchPullRequestStatusInput {
  remoteUrl: string;
  token: string;
  head: string;
  base?: string;
}

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'maharness-coding-session',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function safeErrorMessage(status: number, payload: unknown): string {
  const msg =
    payload && typeof payload === 'object' && typeof (payload as { message?: unknown }).message === 'string'
      ? (payload as { message: string }).message
      : `HTTP ${status}`;
  return `查询 PR 状态失败：${msg}`.slice(0, 300);
}

function pickCandidate(list: unknown[], base?: string): Record<string, unknown> | undefined {
  const items = list.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');
  const baseMatched = base ? items.filter((item) => (item.base as { ref?: string } | undefined)?.ref === base) : items;
  const pool = baseMatched.length ? baseMatched : items;
  return pool.find((item) => item.state === 'open') ?? pool[0];
}

function strOf(v: unknown, fallback = ''): string {
  return typeof v === 'string' && v ? v : fallback;
}

function nestedField(obj: Record<string, unknown>, key: string, field: string): string | undefined {
  const inner = obj[key];
  if (inner && typeof inner === 'object') {
    const val = (inner as Record<string, unknown>)[field];
    if (typeof val === 'string') return val;
  }
  return undefined;
}

function mapPrStatus(candidate: Record<string, unknown>, detail: unknown): PullRequestStatusResult {
  const d = detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : {};
  const merged = d.merged === true || d.merged_at != null || candidate.merged_at != null;
  return {
    found: true,
    number: candidate.number as number,
    title: strOf(d.title, strOf(candidate.title)),
    state: merged ? 'merged' : strOf(d.state, strOf(candidate.state)),
    draft: d.draft === true || candidate.draft === true,
    merged,
    mergeable: typeof d.mergeable === 'boolean' ? d.mergeable : null,
    mergeableState: typeof d.mergeable_state === 'string' ? d.mergeable_state : undefined,
    url: strOf(d.html_url, strOf(candidate.html_url)),
    headSha: nestedField(d, 'head', 'sha') ?? nestedField(candidate, 'head', 'sha'),
    baseRef: nestedField(d, 'base', 'ref') ?? nestedField(candidate, 'base', 'ref'),
    updatedAt: strOf(d.updated_at, strOf(candidate.updated_at)),
  };
}

export async function fetchPullRequestStatus(
  fetchImpl: typeof fetch,
  input: FetchPullRequestStatusInput,
): Promise<PullRequestStatusResult> {
  const repo = parseGitHubRemote(input.remoteUrl);
  if (!repo) throw new Error('PR 状态同步仅支持 GitHub 远程仓库（HTTPS 或 git@github.com 形式）');
  const q = new URLSearchParams({ head: `${repo.owner}:${input.head}`, state: 'all', per_page: '20', sort: 'updated', direction: 'desc' });
  const listRes = await fetchImpl(`https://api.github.com/repos/${repo.owner}/${repo.repo}/pulls?${q.toString()}`, {
    headers: headers(input.token),
  });
  const listBody = await readJson(listRes);
  if (!listRes.ok) throw new Error(safeErrorMessage(listRes.status, listBody));
  const candidate = Array.isArray(listBody) ? pickCandidate(listBody, input.base) : undefined;
  if (!candidate || typeof candidate.number !== 'number') return { found: false };
  const detailRes = await fetchImpl(`https://api.github.com/repos/${repo.owner}/${repo.repo}/pulls/${candidate.number}`, {
    headers: headers(input.token),
  });
  if (!detailRes.ok) throw new Error(safeErrorMessage(detailRes.status, await readJson(detailRes)));
  return mapPrStatus(candidate, await readJson(detailRes));
}
