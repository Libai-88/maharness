// server/coding/github.ts —— GitHub 远程解析与 PR 创建（仅 REST，不落库 token）。
export interface GitHubRepoRef {
  owner: string;
  repo: string;
}

export interface PullRequestResult {
  number: number;
  url: string;
}

/** 解析 GitHub HTTPS / SSH 远程地址；其它主机返回 undefined（PR 仅支持 GitHub）。 */
export function parseGitHubRemote(url: string): GitHubRepoRef | undefined {
  const trimmed = url.trim();
  const https = /^https?:\/\/(?:[^@/]+@)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (https) return { owner: https[1], repo: https[2].replace(/\.git$/i, '') };
  const ssh = /^(?:ssh:\/\/)?git@github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (ssh) return { owner: ssh[1], repo: ssh[2].replace(/\.git$/i, '') };
  return undefined;
}

/** 去掉远程 URL 中可能携带的凭据，仅用于错误信息/展示。 */
export function sanitizeRemoteUrl(url: string): string {
  return url.replace(/^(https?:\/\/)[^@/]+@/i, '$1');
}

export function remoteNeedsHttpToken(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

export async function createPullRequest(
  fetchImpl: typeof fetch,
  input: { remoteUrl: string; token: string; title: string; body: string; head: string; base: string },
): Promise<PullRequestResult> {
  const repo = parseGitHubRemote(input.remoteUrl);
  if (!repo) throw new Error('PR 仅支持 GitHub 远程仓库（HTTPS 或 git@github.com 形式）');
  const response = await fetchImpl(`https://api.github.com/repos/${repo.owner}/${repo.repo}/pulls`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'maharness-coding-session',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({ title: input.title, body: input.body, head: input.head, base: input.base }),
  });
  let payload: Record<string, unknown> = {};
  try {
    const parsed = await response.json();
    if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const message = typeof payload.message === 'string' ? payload.message : `HTTP ${response.status}`;
    const details = Array.isArray(payload.errors)
      ? ` (${(payload.errors as { message?: string }[])
          .map((item) => item.message)
          .filter(Boolean)
          .join('; ')})`
      : '';
    throw new Error(`创建 PR 失败：${message}${details}`);
  }
  const number = typeof payload.number === 'number' ? payload.number : 0;
  const url = typeof payload.html_url === 'string' ? payload.html_url : '';
  if (!number || !url) throw new Error('创建 PR 失败：GitHub 返回缺少 number/html_url');
  return { number, url };
}
