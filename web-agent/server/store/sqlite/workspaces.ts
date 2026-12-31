/** server/store/sqlite/workspaces.ts —— 工作区登记与会话解绑仓储（ADR 0007） */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { workspacePathKey } from '../../workspace-path';

export interface WorkspaceRow {
  id: string;
  path: string;
  name: string | null;
  createdAt: number;
}

export class SqliteWorkspaceRepo {
  constructor(private readonly db: Database.Database) {}

  listWorkspaces(): WorkspaceRow[] {
    return this.db
      .prepare('SELECT id, path, name, created_at AS createdAt FROM workspaces ORDER BY created_at ASC')
      .all() as WorkspaceRow[];
  }

  addWorkspace(path: string, name?: string): WorkspaceRow {
    const key = workspacePathKey(path);
    const existing = this.listWorkspaces().find((workspace) => workspacePathKey(workspace.path) === key);
    if (existing) {
      if (name) this.db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name, existing.id);
      return this.listWorkspaces().find((w) => w.id === existing.id) ?? existing;
    }
    const id = randomUUID();
    const createdAt = Date.now();
    this.db.prepare('INSERT INTO workspaces (id, path, created_at, name) VALUES (?,?,?,?)').run(id, path, createdAt, name ?? null);
    return { id, path, name: name ?? null, createdAt };
  }

  countSessionsForWorkspace(workspaceId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE workspace_id = ?').get(workspaceId) as { n: number }).n;
  }

  /** 删除登记项；默认拒绝有会话引用的工作区，force=true 时先解绑再删。 */
  removeWorkspace(id: string, force = false): boolean {
    const remove = this.db.transaction(() => {
      if (this.countSessionsForWorkspace(id) > 0) {
        if (!force) return false;
        this.db.prepare('UPDATE sessions SET workspace_id = NULL WHERE workspace_id = ?').run(id);
      }
      return this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id).changes > 0;
    });
    return remove();
  }
}
