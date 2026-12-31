/** server/store/sqlite/personas.ts —— 用户人设仓储（ADR 0007） */
import type Database from 'better-sqlite3';
import type { PersonaRow } from '../../db-schema';

export class SqlitePersonaRepo {
  constructor(private readonly db: Database.Database) {}

  listPersonas(): PersonaRow[] {
    return this.db
      .prepare(
        'SELECT id, name, content, enabled, sort_order AS sortOrder, created_at AS createdAt, updated_at AS updatedAt FROM personas ORDER BY sort_order ASC, created_at ASC',
      )
      .all() as PersonaRow[];
  }

  getPersona(id: string): PersonaRow | undefined {
    return this.db
      .prepare(
        'SELECT id, name, content, enabled, sort_order AS sortOrder, created_at AS createdAt, updated_at AS updatedAt FROM personas WHERE id = ?',
      )
      .get(id) as PersonaRow | undefined;
  }

  upsertPersona(p: { id: string; name: string; content: string; enabled?: number; sortOrder?: number }): void {
    const now = Date.now();
    const existing = this.getPersona(p.id);
    if (existing) {
      this.db
        .prepare('UPDATE personas SET name=?, content=?, enabled=?, sort_order=?, updated_at=? WHERE id=?')
        .run(p.name, p.content, p.enabled ?? existing.enabled, p.sortOrder ?? existing.sortOrder, now, p.id);
    } else {
      this.db
        .prepare('INSERT INTO personas (id, name, content, enabled, sort_order, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(p.id, p.name, p.content, p.enabled ?? 1, p.sortOrder ?? 0, now, now);
    }
  }

  deletePersona(id: string): void {
    this.db.prepare('DELETE FROM personas WHERE id = ?').run(id);
  }
}
