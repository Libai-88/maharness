// server/store/coding-repo.ts —— CodingSession / CodingRound 持久化（路径固定在 maharness 数据目录）。
import type Database from 'better-sqlite3';

export interface CodingSessionRow {
  id: string;
  tenantId: string;
  workspaceId?: string;
  workspacePath: string;
  title: string;
  branch: string;
  worktreePath: string;
  baseBranch?: string;
  baseSha: string;
  headSha: string;
  status: 'active' | 'deleted' | 'failed' | 'merged';
  chatSessionId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CodingRoundRow {
  id: string;
  codingSessionId: string;
  tenantId: string;
  agent: string;
  objective: string;
  status: 'running' | 'completed' | 'failed' | 'no_changes' | 'rolled_back';
  baseSha: string;
  headSha?: string;
  commitSha?: string;
  changeId?: string;
  digest?: string;
  summary?: string;
  filesChanged: number;
  error?: string;
  createdAt: number;
  finishedAt?: number;
}

interface RawSession {
  id: string;
  tenant_id: string;
  workspace_id: string | null;
  workspace_path: string;
  title: string;
  branch: string;
  worktree_path: string;
  base_branch: string | null;
  base_sha: string;
  head_sha: string;
  status: CodingSessionRow['status'];
  chat_session_id: string | null;
  created_at: number;
  updated_at: number;
}

interface RawRound {
  id: string;
  coding_session_id: string;
  tenant_id: string;
  agent: string;
  objective: string;
  status: CodingRoundRow['status'];
  base_sha: string;
  head_sha: string | null;
  commit_sha: string | null;
  change_id: string | null;
  digest: string | null;
  summary: string | null;
  files_changed: number;
  error: string | null;
  created_at: number;
  finished_at: number | null;
}

function mapSession(raw: RawSession): CodingSessionRow {
  return {
    id: raw.id,
    tenantId: raw.tenant_id,
    ...(raw.workspace_id ? { workspaceId: raw.workspace_id } : {}),
    workspacePath: raw.workspace_path,
    title: raw.title,
    branch: raw.branch,
    worktreePath: raw.worktree_path,
    ...(raw.base_branch ? { baseBranch: raw.base_branch } : {}),
    baseSha: raw.base_sha,
    headSha: raw.head_sha,
    status: raw.status,
    ...(raw.chat_session_id ? { chatSessionId: raw.chat_session_id } : {}),
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

function mapRound(raw: RawRound): CodingRoundRow {
  return {
    id: raw.id,
    codingSessionId: raw.coding_session_id,
    tenantId: raw.tenant_id,
    agent: raw.agent,
    objective: raw.objective,
    status: raw.status,
    baseSha: raw.base_sha,
    ...(raw.head_sha ? { headSha: raw.head_sha } : {}),
    ...(raw.commit_sha ? { commitSha: raw.commit_sha } : {}),
    ...(raw.change_id ? { changeId: raw.change_id } : {}),
    ...(raw.digest ? { digest: raw.digest } : {}),
    ...(raw.summary ? { summary: raw.summary } : {}),
    filesChanged: raw.files_changed,
    ...(raw.error ? { error: raw.error } : {}),
    createdAt: raw.created_at,
    ...(raw.finished_at ? { finishedAt: raw.finished_at } : {}),
  };
}

const SESSION_PATCH_MAP: Record<string, string> = {
  title: 'title',
  headSha: 'head_sha',
  status: 'status',
  updatedAt: 'updated_at',
};

export class CodingRepository {
  constructor(private readonly db: Database.Database) {}

  createSession(row: CodingSessionRow): CodingSessionRow {
    this.db
      .prepare(
        `INSERT INTO coding_sessions
         (id, tenant_id, workspace_id, workspace_path, title, branch, worktree_path, base_branch, base_sha, head_sha, status, chat_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.tenantId,
        row.workspaceId ?? null,
        row.workspacePath,
        row.title,
        row.branch,
        row.worktreePath,
        row.baseBranch ?? null,
        row.baseSha,
        row.headSha,
        row.status,
        row.chatSessionId ?? null,
        row.createdAt,
        row.updatedAt,
      );
    return this.getSession(row.id) as CodingSessionRow;
  }

  getSession(id: string): CodingSessionRow | undefined {
    const raw = this.db.prepare('SELECT * FROM coding_sessions WHERE id = ?').get(id) as RawSession | undefined;
    return raw ? mapSession(raw) : undefined;
  }

  listSessions(tenantId: string, includeDeleted = false): CodingSessionRow[] {
    const sql = includeDeleted
      ? 'SELECT * FROM coding_sessions WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT 100'
      : "SELECT * FROM coding_sessions WHERE tenant_id = ? AND status != 'deleted' ORDER BY updated_at DESC LIMIT 100";
    return (this.db.prepare(sql).all(tenantId) as RawSession[]).map(mapSession);
  }

  /** 会话搜索：标题/分支/ID/工作区路径与轮次目标/摘要，按状态过滤，最近更新优先。 */
  searchSessions(tenantId: string, query: string, status: 'all' | 'active' | 'merged' = 'all'): CodingSessionRow[] {
    const needle = query.trim().toLowerCase();
    const baseWhere = "s.tenant_id = ? AND s.status != 'deleted'";
    const statusClause = status === 'all' ? '' : ' AND s.status = ?';
    if (!needle) {
      const sql = `SELECT s.* FROM coding_sessions s WHERE ${baseWhere}${statusClause} ORDER BY s.updated_at DESC LIMIT 100`;
      const args = status === 'all' ? [tenantId] : [tenantId, status];
      return (this.db.prepare(sql).all(...args) as RawSession[]).map(mapSession);
    }
    const sql = `SELECT DISTINCT s.* FROM coding_sessions s
      LEFT JOIN coding_rounds r ON r.coding_session_id = s.id
      WHERE ${baseWhere}${statusClause}
        AND (instr(lower(s.title), ?) > 0 OR instr(lower(s.branch), ?) > 0 OR instr(lower(s.id), ?) > 0
          OR instr(lower(s.workspace_path), ?) > 0 OR instr(lower(COALESCE(r.objective, '')), ?) > 0
          OR instr(lower(COALESCE(r.summary, '')), ?) > 0)
      ORDER BY s.updated_at DESC LIMIT 100`;
    const args = [tenantId, ...(status === 'all' ? [] : [status]), needle, needle, needle, needle, needle, needle];
    return (this.db.prepare(sql).all(...args) as RawSession[]).map(mapSession);
  }

  updateSession(id: string, patch: { title?: string; headSha?: string; status?: CodingSessionRow['status']; updatedAt?: number }): void {
    const entries = Object.entries(patch).filter(([key, value]) => SESSION_PATCH_MAP[key] && value !== undefined);
    if (!entries.length) return;
    const sets = entries.map(([key]) => `${SESSION_PATCH_MAP[key]} = ?`).join(', ');
    this.db.prepare(`UPDATE coding_sessions SET ${sets} WHERE id = ?`).run(...entries.map(([, value]) => value), id);
  }

  deleteSessionRow(id: string): void {
    this.db.prepare('DELETE FROM coding_rounds WHERE coding_session_id = ?').run(id);
    this.db.prepare('DELETE FROM coding_sessions WHERE id = ?').run(id);
  }

  createRound(row: CodingRoundRow): CodingRoundRow {
    this.db
      .prepare(
        `INSERT INTO coding_rounds
         (id, coding_session_id, tenant_id, agent, objective, status, base_sha, head_sha, commit_sha, change_id, digest, summary, files_changed, error, created_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.codingSessionId,
        row.tenantId,
        row.agent,
        row.objective,
        row.status,
        row.baseSha,
        row.headSha ?? null,
        row.commitSha ?? null,
        row.changeId ?? null,
        row.digest ?? null,
        row.summary ?? null,
        row.filesChanged,
        row.error ?? null,
        row.createdAt,
        row.finishedAt ?? null,
      );
    return this.getRound(row.id) as CodingRoundRow;
  }

  finishRound(
    id: string,
    patch: {
      status: CodingRoundRow['status'];
      headSha?: string;
      commitSha?: string;
      changeId?: string;
      digest?: string;
      summary?: string;
      filesChanged?: number;
      error?: string;
      finishedAt: number;
    },
  ): CodingRoundRow | undefined {
    this.db
      .prepare(
        `UPDATE coding_rounds SET status = ?, head_sha = COALESCE(?, head_sha), commit_sha = COALESCE(?, commit_sha),
           change_id = COALESCE(?, change_id), digest = COALESCE(?, digest), summary = COALESCE(?, summary),
           files_changed = COALESCE(?, files_changed), error = COALESCE(?, error), finished_at = ? WHERE id = ?`,
      )
      .run(
        patch.status,
        patch.headSha ?? null,
        patch.commitSha ?? null,
        patch.changeId ?? null,
        patch.digest ?? null,
        patch.summary ?? null,
        patch.filesChanged ?? null,
        patch.error ?? null,
        patch.finishedAt,
        id,
      );
    return this.getRound(id);
  }

  /** 启动时把上次进程遗留的 running 轮次标为失败（内存等待者已不存在）。 */
  failRunningRounds(reason = '服务重启，本轮执行已中断', now = Date.now()): number {
    const info = this.db
      .prepare("UPDATE coding_rounds SET status = 'failed', error = COALESCE(error, ?), finished_at = ? WHERE status = 'running'")
      .run(reason, now);
    return info.changes;
  }

  /** 把指定轮次标记为已回滚（保留 headSha/diff 供历史查看）。 */
  markRoundsRolledBack(ids: string[], now = Date.now()): void {
    const stmt = this.db.prepare(
      "UPDATE coding_rounds SET status = 'rolled_back', finished_at = COALESCE(finished_at, ?) WHERE id = ? AND status = 'completed'",
    );
    for (const id of ids) stmt.run(now, id);
  }

  getRound(id: string): CodingRoundRow | undefined {
    const raw = this.db.prepare('SELECT * FROM coding_rounds WHERE id = ?').get(id) as RawRound | undefined;
    return raw ? mapRound(raw) : undefined;
  }

  listRounds(codingSessionId: string): CodingRoundRow[] {
    const rows = this.db
      .prepare('SELECT * FROM coding_rounds WHERE coding_session_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(codingSessionId) as RawRound[];
    return rows.map(mapRound);
  }
}
