/**
 * server/tests/db.spec.ts —— Store 会话/断点生命周期回归测试
 * 覆盖：deleteSession/deleteSessions 级联清理 agent_checkpoints（修复前删除
 * 会话留下孤儿断点，resume=true 会"复活"已删会话）；/clear（clearSessionMessages）
 * 同样清断点。
 */
import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ConcurrentStoreWriteError, Store } from '../db';
import { MIGRATION_MANIFEST, fileChecksum } from '../migrations/runner';
import { encryptSecret, decryptSecret, isEncrypted } from '../secrets';
import { decryptPurposeSecret, isPurposeEncrypted, secretPurpose } from '../../kernel/secret-box';
import type { ViewPayload } from '../../contracts/ui';
import { sessionCountQuery, sessionLastMessageQuery, sessionListQuery } from '../store/sqlite/session-query';
import { decodeMessageCursor } from '../message-cursor';

const roots: string[] = [];

function newStore(): { store: Store; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'mh-db-'));
  roots.push(root);
  const store = new Store(join(root, 'test.db'));
  return {
    store,
    cleanup: () => {
      store.close();
    },
  };
}

after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* 句柄迟释放 */
    }
  }
});

describe('Store 版本化迁移与数据库自动维护（API-04）', () => {
  test('迁移清单连续、校验和稳定且终点等于当前 schema 版本', () => {
    const { migrations, schemaVersion, minSupportedVersion } = MIGRATION_MANIFEST;
    assert.equal(schemaVersion, Store.DB_SCHEMA_VERSION);
    assert.equal(minSupportedVersion, 15);
    assert.deepEqual(
      migrations.map((entry) => entry.version),
      [15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30],
    );
    for (const entry of migrations) {
      assert.equal(fileChecksum(entry), entry.sha256, `migration ${entry.file} checksum drifted; published migrations are immutable`);
    }
  });

  test('v15 库升级到当前版本并记录不可变迁移；重开幂等', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-v15-upgrade-'));
    const path = join(root, 'agent.db');
    try {
      const initial = new Store(path);
      const session = initial.createSession('preserved');
      initial.close();
      const raw = new Database(path);
      raw.pragma('user_version = 15');
      raw.exec(`DROP TABLE schema_migrations;
        DROP TABLE IF EXISTS session_search;
        DROP TABLE IF EXISTS session_search_state;
        DROP INDEX organization_society_tasks_provenance;
        ALTER TABLE organization_society_tasks_v1 DROP COLUMN capability_source;
        ALTER TABLE organization_society_tasks_v1 DROP COLUMN team_mode;
        ALTER TABLE experience_reviews_v1 DROP COLUMN reviewer_model;
        ALTER TABLE messages DROP COLUMN view_json;
        ALTER TABLE messages DROP COLUMN images_json;
        ALTER TABLE sessions DROP COLUMN workspace;
        DROP INDEX IF EXISTS sessions_workspace_id;
        DROP INDEX IF EXISTS idx_sessions_tenant_order;
        DROP INDEX IF EXISTS idx_sessions_tenant_workspace_order;
        DROP INDEX IF EXISTS idx_sessions_tenant_workspace_updated;
        ALTER TABLE sessions DROP COLUMN workspace_id;
        ALTER TABLE workspaces DROP COLUMN name;`);
      raw.close();
      const upgraded = new Store(path);
      try {
        assert.equal(upgraded.schemaVersion, 30);
        assert.equal(upgraded.listSessions()[0]?.id, session.id);
      } finally {
        upgraded.close();
      }
      const verified = new Database(path, { readonly: true });
      try {
        const rows = verified.prepare('SELECT version,name,sha256 FROM schema_migrations ORDER BY version').all() as {
          version: number;
          name: string;
        }[];
        assert.deepEqual(
          rows.map((row) => row.version),
          [15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30],
        );
        assert.equal(rows[1]!.name, '002_v16.sql');
        assert.equal(rows[2]!.name, '003_v17_view.sql');
        assert.equal(rows[3]!.name, '004_v18_workspace.sql');
        assert.equal(rows[4]!.name, '005_v19_session_workspace_id.sql');
        assert.equal(rows[5]!.name, '006_v20_workspace_integrity.sql');
        assert.equal(rows[6]!.name, '007_v21_session_scope_index.sql');
        assert.equal(rows[7]!.name, '008_v22_session_search.sql');
        assert.equal(rows[8]!.name, '009_v23_session_search_version.sql');
        assert.equal(rows[9]!.name, '010_v24_session_list_indexes.sql');
        assert.equal(rows[10]!.name, '011_v25_automation_delivery.sql');
        const deliveryTables = verified
          .prepare(
            "SELECT name FROM sqlite_master WHERE name IN ('automation_delivery_policies_v1','automation_delivery_proposals_v1','automation_delivery_receipts_v1') ORDER BY name",
          )
          .all() as { name: string }[];
        assert.deepEqual(
          deliveryTables.map((row) => row.name),
          ['automation_delivery_policies_v1', 'automation_delivery_proposals_v1', 'automation_delivery_receipts_v1'],
        );
        const searchTables = verified
          .prepare("SELECT name FROM sqlite_master WHERE name IN ('session_search','session_search_state') ORDER BY name")
          .all() as { name: string }[];
        assert.deepEqual(
          searchTables.map((row) => row.name),
          ['session_search', 'session_search_state'],
        );
        const sessionIndexes = verified.prepare("PRAGMA index_list('sessions')").all() as { name: string }[];
        assert.ok(sessionIndexes.some((index) => index.name === 'idx_sessions_tenant_workspace_order'));
        const columns = verified.prepare('PRAGMA table_info(organization_society_tasks_v1)').all() as { name: string }[];
        assert.ok(columns.some((column) => column.name === 'capability_source'));
        assert.ok(columns.some((column) => column.name === 'team_mode'));
        const messageColumns = verified.prepare('PRAGMA table_info(messages)').all() as { name: string }[];
        assert.ok(messageColumns.some((column) => column.name === 'view_json'));
        assert.ok(messageColumns.some((column) => column.name === 'images_json'));
        const stateColumns = verified.prepare('PRAGMA table_info(session_search_state)').all() as { name: string }[];
        assert.ok(stateColumns.some((column) => column.name === 'index_version'));
      } finally {
        verified.close();
      }
      const reopened = new Store(path);
      try {
        assert.equal(reopened.schemaVersion, 30);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('v16 库升级后保留消息与会话工作区并支持写入视图', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-v16-upgrade-'));
    const path = join(root, 'agent.db');
    const view: ViewPayload = {
      v: 1,
      spec: { root: 'root', elements: { root: { type: 'Text', props: { content: '文件内容' } } } },
      meta: { generatedBy: 'tool', createdAt: 1765296000000, sourceName: 'read_file' },
    };
    try {
      const initial = new Store(path);
      const session = initial.createSession('model', 'provider');
      initial.addMessage({ sessionId: session.id, role: 'assistant', content: '历史答复' });
      initial.close();

      const raw = new Database(path);
      raw.exec(`DELETE FROM schema_migrations WHERE version >= 17;
        DROP TABLE IF EXISTS session_search;
        DROP TABLE IF EXISTS session_search_state;
        ALTER TABLE messages DROP COLUMN view_json;
        ALTER TABLE messages DROP COLUMN images_json;
        ALTER TABLE sessions DROP COLUMN workspace;
        DROP INDEX IF EXISTS sessions_workspace_id;
        DROP INDEX IF EXISTS idx_sessions_tenant_order;
        DROP INDEX IF EXISTS idx_sessions_tenant_workspace_order;
        DROP INDEX IF EXISTS idx_sessions_tenant_workspace_updated;
        ALTER TABLE sessions DROP COLUMN workspace_id;
        ALTER TABLE workspaces DROP COLUMN name;`);
      raw
        .prepare('INSERT INTO runs_v2 (id, session_id, tenant_id, status, record) VALUES (?, ?, ?, ?, ?)')
        .run('legacy-run', session.id, 'default', 'completed', JSON.stringify({ authorization: { workspace: root } }));
      raw.pragma('user_version = 16');
      raw.close();

      const upgraded = new Store(path);
      try {
        assert.equal(upgraded.schemaVersion, 30);
        assert.equal(upgraded.listSessions()[0]?.workspace, root);
        assert.equal(upgraded.listMessages(session.id)[0]?.content, '历史答复');
        upgraded.addMessage({
          sessionId: session.id,
          role: 'assistant',
          content: '带视图的答复',
          view,
        });
        const stored = upgraded.listMessages(session.id).find((message) => message.content === '带视图的答复');
        assert.deepEqual(stored?.view, view);
      } finally {
        upgraded.close();
      }
      const reopened = new Store(path);
      try {
        assert.deepEqual(
          reopened.listMessages(session.id).map((message) => message.content),
          ['历史答复', '带视图的答复'],
        );
        assert.deepEqual(reopened.listMessages(session.id)[1]?.view, view);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('v18 库升级按项目路径与团队租户子目录回填 workspace_id', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-v18-workspace-id-'));
    const path = join(root, 'agent.db');
    const projectPath = join(root, 'project');
    mkdirSync(projectPath, { recursive: true });
    try {
      const initial = new Store(path);
      const project = initial.addWorkspace(projectPath, '示例项目');
      const defaultSession = initial.createSession('m', '', 'default', projectPath);
      const teamSession = initial.createSession('m', '', 'tenant-1', join(projectPath, '.tenants', 'tenant-1'));
      initial.close();

      const raw = new Database(path);
      raw.exec(`DELETE FROM schema_migrations WHERE version >= 19;
        DROP TABLE IF EXISTS session_search;
        DROP TABLE IF EXISTS session_search_state;
        DROP INDEX IF EXISTS sessions_workspace_id;
        DROP INDEX IF EXISTS idx_sessions_tenant_order;
        DROP INDEX IF EXISTS idx_sessions_tenant_workspace_order;
        DROP INDEX IF EXISTS idx_sessions_tenant_workspace_updated;
        ALTER TABLE sessions DROP COLUMN workspace_id;
        ALTER TABLE messages DROP COLUMN images_json;
        PRAGMA user_version = 18;`);
      raw.close();

      const upgraded = new Store(path);
      try {
        assert.equal(upgraded.getSession(defaultSession.id)?.workspaceId, project.id);
        assert.equal(upgraded.getSession(teamSession.id)?.workspaceId, project.id, '团队租户的 .tenants 子目录应回填到项目 id');
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('v20 迁移合并等价工作区路径并把会话迁到保留项', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-v20-workspace-integrity-'));
    const path = join(root, 'agent.db');
    const projectPath = join(root, 'project');
    mkdirSync(projectPath, { recursive: true });
    try {
      const initial = new Store(path);
      const project = initial.addWorkspace(projectPath, '示例项目');
      const session = initial.createSession('m', '', 'default', projectPath, project.id);
      initial.close();

      const raw = new Database(path);
      raw.exec(`DROP INDEX IF EXISTS idx_workspaces_path_key;
        DROP TABLE IF EXISTS session_search;
        DROP TABLE IF EXISTS session_search_state;
        DELETE FROM schema_migrations WHERE version >= 20;
        ALTER TABLE messages DROP COLUMN images_json;
        PRAGMA user_version = 19;`);
      raw
        .prepare('INSERT INTO workspaces (id, path, created_at, name) VALUES (?,?,?,?)')
        .run('duplicate-workspace', `${projectPath.replace(/\\/g, '/')}/`, Date.now() + 1000, '重复项');
      raw.prepare('UPDATE sessions SET workspace_id = ? WHERE id = ?').run('duplicate-workspace', session.id);
      raw.close();

      const upgraded = new Store(path);
      try {
        assert.equal(upgraded.schemaVersion, 30);
        assert.equal(upgraded.listWorkspaces().length, 1, '等价路径只保留最早一行');
        assert.equal(upgraded.getSession(session.id)?.workspaceId, project.id, '会话引用应迁到保留项');
        const raw = new Database(path);
        try {
          assert.throws(
            () =>
              raw
                .prepare('INSERT INTO workspaces (id, path, created_at, name) VALUES (?,?,?,?)')
                .run('another-duplicate', `${projectPath.replace(/\\/g, '/')}/`, Date.now() + 2000, '再次重复'),
            /UNIQUE|unique/i,
            '唯一索引应兜住再次插入',
          );
        } finally {
          raw.close();
        }
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('删除工作区默认保护会话，force 时解绑后删除', () => {
    const { store, cleanup } = newStore();
    const root = mkdtempSync(join(tmpdir(), 'mh-workspace-delete-'));
    try {
      const project = store.addWorkspace(root, '待删工作区');
      const session = store.createSession('m', '', 'default', root, project.id);
      assert.equal(store.removeWorkspace(project.id), false, '有会话引用时默认拒绝');
      assert.equal(store.getSession(session.id)?.workspaceId, project.id);
      assert.equal(store.removeWorkspace(project.id, true), true, 'force 应解绑并删除');
      assert.equal(store.getSession(session.id)?.workspaceId, undefined);
      assert.equal(store.getSession(session.id)?.workspace, root, '兼容路径保留');
    } finally {
      cleanup();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('迁移失败回滚且保留旧版本；备份可恢复原会话与未知配置', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-failed-migration-'));
    const path = join(root, 'agent.db');
    try {
      const initial = new Store(path);
      const session = initial.createSession('preserved');
      initial.close();
      const raw = new Database(path);
      raw.pragma('user_version = 15');
      raw.exec('DROP TABLE schema_migrations; DROP TABLE organization_society_tasks_v1');
      raw.close();
      const configFile = join(root, 'config.json');
      writeFileSync(configFile, '{"custom":{"unknown":42}}');
      assert.throws(() => new Store(path, { migrationSources: { configFile, pluginDirs: [] } }), /迁移.*失败|no such table/);
      const failed = new Database(path);
      assert.equal(failed.pragma('user_version', { simple: true }), 15);
      failed.close();
      const snapshot = readdirSync(root).find((name) => name.includes('.pre-v2-') && name.endsWith('.sqlite'))!;
      const backup = new Database(join(root, snapshot), { readonly: true });
      assert.equal((backup.prepare('SELECT id FROM sessions').get() as { id: string }).id, session.id);
      assert.equal(backup.pragma('integrity_check', { simple: true }), 'ok');
      backup.close();
      assert.equal(JSON.parse(readFileSync(join(root, `${snapshot}.config.json`), 'utf8')).custom.unknown, 42);
      copyFileSync(join(root, snapshot), path);
      const restored = new Database(path);
      assert.equal(restored.pragma('user_version', { simple: true }), 15);
      restored.close();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  test('低于最低支持版本的旧库 fail-closed 并提示导出或恢复备份', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-v2-backup-'));
    const dbFile = join(root, 'agent.db');
    try {
      const initial = new Store(dbFile);
      const session = initial.createSession('model');
      initial.close();
      const raw = new Database(dbFile);
      raw.pragma('user_version = 1');
      raw.close();
      const configFile = join(root, 'config.json');
      writeFileSync(configFile, JSON.stringify({ customRule: 'preserve' }));
      assert.throws(() => new Store(dbFile, { migrationSources: { configFile, pluginDirs: [] } }), /低于最低支持的 15.*db:export/);
      const untouched = new Database(dbFile, { readonly: true });
      try {
        assert.equal(untouched.pragma('user_version', { simple: true }), 1, '拒绝升级时不改动旧库版本');
        assert.equal((untouched.prepare('SELECT id FROM sessions').get() as { id: string }).id, session.id);
      } finally {
        untouched.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  test('新库与历史库都推进到当前 schema 版本，数据在重开后保留', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-mig-'));
    try {
      const dbPath = join(root, 'mig.db');
      const fresh = new Store(dbPath);
      const workspace = join(root, 'project');
      const session = fresh.createSession('m', '', 'default', workspace);
      assert.equal(fresh.schemaVersion, Store.DB_SCHEMA_VERSION);
      fresh.close();

      // 历史库：user_version=0 且已有表（等价于版本机制引入前的库）
      const legacyPath = join(root, 'legacy.db');
      copyFileSync(dbPath, legacyPath);
      const legacy = new Database(legacyPath);
      legacy.pragma('user_version = 0');
      legacy.close();

      const reopened = new Store(legacyPath);
      try {
        assert.equal(reopened.schemaVersion, Store.DB_SCHEMA_VERSION, '历史库自动推进到当前版本');
        assert.equal(reopened.listSessions()[0]?.id, session.id, '数据保留');
        assert.equal(reopened.getSession(session.id)?.workspace, workspace, '会话项目目录保留');
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('更高版本的库 fail-closed 拒绝打开', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-future-'));
    try {
      const dbPath = join(root, 'future.db');
      const store = new Store(dbPath);
      store.close();
      const raw = new Database(dbPath);
      raw.pragma(`user_version = ${Store.DB_SCHEMA_VERSION + 1}`);
      raw.close();
      let rejected = false;
      try {
        new Store(dbPath);
      } catch (err) {
        rejected = true;
        assert.match(err instanceof Error ? err.message : String(err), /高于本程序支持的/);
      }
      assert.equal(rejected, true, '更高版本的库应被拒绝打开');
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('损坏自动恢复：主库损坏后 autoMaintain 从备份恢复数据', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-recover-'));
    try {
      const dbPath = join(root, 'agent.db');
      const store = new Store(dbPath);
      const session = store.createSession('m');
      store.close();

      mkdirSync(join(root, 'backups'), { recursive: true });
      copyFileSync(dbPath, join(root, 'backups', 'agent-2026-01-01T00-00-00.db'));
      writeFileSync(dbPath, 'not-a-sqlite-file');

      Store.autoMaintain(dbPath);
      const reopened = new Store(dbPath);
      try {
        assert.equal(reopened.listSessions()[0]?.id, session.id, '数据从备份恢复');
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('启动备份轮转：只保留最近 BACKUP_KEEP 份', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-rotate-'));
    try {
      const dbPath = join(root, 'agent.db');
      const store = new Store(dbPath);
      store.close();
      mkdirSync(join(root, 'backups'), { recursive: true });
      for (let i = 1; i <= 9; i++) {
        const name = `agent-2026-01-${String(i).padStart(2, '0')}T00-00-00.db`;
        writeFileSync(join(root, 'backups', name), Buffer.alloc(16));
      }
      Store.autoMaintain(dbPath);
      const remaining = readdirSync(join(root, 'backups')).filter((f) => f.startsWith('agent-'));
      assert.equal(remaining.length, Store.BACKUP_KEEP, `轮转后应剩 ${Store.BACKUP_KEEP} 份`);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe('Store 级联清理（会话 ↔ 断点）', () => {
  test('授权审计有限保留并在 Store 重开后可查询', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-auth-audit-'));
    const dbPath = join(root, 'audit.db');
    const store = new Store(dbPath);
    store.appendAuthorizationAudit({
      outcome: 'denied',
      subject: 'anonymous',
      capability: 'http:post',
      object: '/api/workspaces',
      reason: 'api-token-required',
      occurredAt: 1234,
    });
    store.close();
    try {
      const reopened = new Store(dbPath);
      try {
        assert.deepEqual(reopened.listAuthorizationAudit(1), [
          {
            id: 1,
            occurredAt: 1234,
            outcome: 'denied',
            subject: 'anonymous',
            capability: 'http:post',
            object: '/api/workspaces',
            reason: 'api-token-required',
          },
        ]);
        assert.equal(reopened.listAuthorizationAudit(0).length, 1, 'limit 下限为 1');
        assert.equal(reopened.listAuthorizationAudit(9999).length, 1, '读取上限安全裁剪');
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('任务验收与 Trace 引用在 Store 重开后保留', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-task-verification-'));
    const dbPath = join(root, 'task.db');
    const store = new Store(dbPath);
    const session = store.createSession('m');
    const message = store.addMessage({ sessionId: session.id, role: 'assistant', content: '部分完成' });
    store.updateMessageTaskVerification(message.id, {
      status: 'partial',
      objective: '完成两项',
      checks: [
        { ok: true, reason: '文件存在' },
        { ok: false, reason: '工具未成功' },
      ],
      evidence: [{ source: 'filesystem', detail: 'out.txt 存在', traceStepId: 'trace-step-1' }],
    });
    store.close();
    try {
      const reopened = new Store(dbPath);
      try {
        assert.deepEqual(reopened.listMessages(session.id)[0]?.taskVerification, {
          status: 'partial',
          objective: '完成两项',
          checks: [
            { ok: true, reason: '文件存在' },
            { ok: false, reason: '工具未成功' },
          ],
          evidence: [{ source: 'filesystem', detail: 'out.txt 存在', traceStepId: 'trace-step-1' }],
        });
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('checkpoint 保存 runId，工具账本完成后可安全回放，pending 不可冒充完成', () => {
    const { store, cleanup } = newStore();
    try {
      const s = store.createSession('m');
      store.saveCheckpoint(s.id, 2, [{ role: 'user', content: '继续' }], 'run-1');
      assert.equal(store.loadCheckpoint(s.id)?.runId, 'run-1');
      assert.equal(store.loadCheckpoint(s.id)?.schemaVersion, Store.CHECKPOINT_SCHEMA_VERSION);
      store.saveCheckpoint(s.id, 2, [{ role: 'user', content: '继续' }], 'run-1', undefined, undefined, 0, {
        phase: 'tool_pending',
        pendingTool: { name: 'write_file', toolCallId: 'call-1', sideEffect: 'write', argsPreview: 'a.txt' },
      });
      const step = store.loadCheckpoint(s.id)?.step;
      assert.equal(step?.phase, 'tool_pending');
      assert.equal(step?.pendingTool?.name, 'write_file');
      const first = store.claimToolEffect('run-1', '2:0:write_file:abc');
      assert.equal(first.state, 'new');
      assert.equal(store.hasPendingToolEffects('run-1'), true);
      const result = { ok: true, data: { written: true } };
      store.completeToolEffect('run-1', '2:0:write_file:abc', result);
      const replay = store.claimToolEffect('run-1', '2:0:write_file:abc');
      assert.equal(replay.state, 'done');
      assert.deepEqual(replay.result, result);
      assert.equal(store.hasPendingToolEffects('run-1'), false);
      assert.equal(store.claimToolEffect('run-1', '2:1:send_http:def').state, 'new');
      assert.equal(store.claimToolEffect('run-1', '2:1:send_http:def').state, 'pending');
      assert.equal(store.hasPendingToolEffects('run-1'), true);
    } finally {
      cleanup();
    }
  });

  test('deleteSession 删除会话同时清理 checkpoint（无孤儿）', () => {
    const { store, cleanup } = newStore();
    try {
      const s = store.createSession('m');
      store.saveCheckpoint(s.id, 2, [{ role: 'user', content: '继续', tool_calls: undefined }]);
      assert.equal(store.loadCheckpoint(s.id) !== undefined, true);

      store.deleteSession(s.id);
      assert.equal(store.getSession(s.id), undefined);
      assert.equal(store.loadCheckpoint(s.id), undefined, '删除会话应级联清理断点');
    } finally {
      cleanup();
    }
  });

  test('审批审计持久化：注册、决策与按租户/会话查询', () => {
    const { store, cleanup } = newStore();
    try {
      const s = store.createSession('m', '', 'tenant-a');
      store.saveApprovalRequest({
        id: 'ap-1',
        sessionId: s.id,
        tenantId: 'tenant-a',
        name: 'write_file',
        summary: '写入文件',
        args: { path: 'a.txt' },
        createdAt: 100,
        expiresAt: 200,
      });
      const pending = store.listApprovalRequests('tenant-a', s.id);
      assert.equal(pending.length, 1);
      assert.equal(pending[0]?.decision, null);
      store.decideApprovalRequest('ap-1', 'approved', 'user');
      const decided = store.listApprovalRequests('tenant-a', s.id);
      assert.equal(decided[0]?.decision, 'approved');
      assert.equal(decided[0]?.reason, 'user');
      assert.equal(store.listApprovalRequests('tenant-b').length, 0);
    } finally {
      cleanup();
    }
  });

  test('重启清理：未决审批标记 expired:restart 并返回会话归属', () => {
    const { store, cleanup } = newStore();
    try {
      const s = store.createSession('m', '', 'tenant-a');
      store.saveApprovalRequest({
        id: 'ap-orphan',
        sessionId: s.id,
        tenantId: 'tenant-a',
        name: 'delete_file',
        summary: '删除文件',
        createdAt: 100,
        expiresAt: 100_000,
      });
      const rows = store.expireOrphanedApprovalRequests(500);
      assert.deepEqual(rows, [{ id: 'ap-orphan', sessionId: s.id, tenantId: 'tenant-a' }]);
      const decided = store.listApprovalRequests('tenant-a', s.id);
      assert.equal(decided[0]?.decision, 'expired');
      assert.equal(decided[0]?.reason, 'restart');
      assert.deepEqual(store.expireOrphanedApprovalRequests(600), []);
    } finally {
      cleanup();
    }
  });

  test('deleteSessions 批量删除同步清理全部断点', () => {
    const { store, cleanup } = newStore();
    try {
      const a = store.createSession('m');
      const b = store.createSession('m');
      store.saveCheckpoint(a.id, 1, [{ role: 'user', content: 'a' }]);
      store.saveCheckpoint(b.id, 1, [{ role: 'user', content: 'b' }]);

      store.deleteSessions([a.id, b.id]);
      assert.equal(store.loadCheckpoint(a.id), undefined);
      assert.equal(store.loadCheckpoint(b.id), undefined);
    } finally {
      cleanup();
    }
  });

  test('clearSessionMessages（/clear）清消息同时清理断点：清空后 resume 不再复活旧任务', () => {
    const { store, cleanup } = newStore();
    try {
      const s = store.createSession('m');
      store.saveCheckpoint(s.id, 3, [{ role: 'user', content: '任务进行中' }]);

      store.clearSessionMessages(s.id);
      assert.equal(store.getSession(s.id) !== undefined, true, '会话本身保留');
      assert.equal(store.loadCheckpoint(s.id), undefined, '/clear 应清理断点');
    } finally {
      cleanup();
    }
  });

  test('checkpoint 同时受消息数和 JSON 字节上限约束，并保留截断标记', () => {
    const { store, cleanup } = newStore();
    try {
      const s = store.createSession('m');
      const history = Array.from({ length: Store.MAX_CHECKPOINT_HISTORY + 40 }, (_, i) => ({
        role: 'user',
        content: `${i}:${'x'.repeat(4000)}`,
      }));
      store.saveCheckpoint(s.id, 9, history, 'bounded-run');
      const cp = store.loadCheckpoint(s.id)!;
      assert.equal(cp.truncated, true);
      assert.equal(cp.originalLength, history.length);
      assert.ok(cp.history.length <= Store.MAX_CHECKPOINT_HISTORY);
      assert.ok(JSON.stringify({ messages: cp.history }).length <= Store.MAX_CHECKPOINT_BYTES);
      assert.equal(cp.history.at(-1)?.content, history.at(-1)?.content);
    } finally {
      cleanup();
    }
  });

  test('checkpoint 兼容旧版直接消息数组格式', () => {
    const { store, cleanup } = newStore();
    try {
      const s = store.createSession('m');
      (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db
        .prepare('INSERT INTO agent_checkpoints (session_id, turn, history, created_at) VALUES (?,?,?,?)')
        .run(s.id, 1, JSON.stringify([{ role: 'user', content: 'legacy' }]), Date.now());
      assert.deepEqual(store.loadCheckpoint(s.id)?.history, [{ role: 'user', content: 'legacy' }]);
      assert.equal(store.loadCheckpoint(s.id)?.schemaVersion, 0);
    } finally {
      cleanup();
    }
  });

  test('未知 checkpoint schema 版本 fail-closed 并清理断点', () => {
    const { store, cleanup } = newStore();
    try {
      const s = store.createSession('m');
      (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db
        .prepare('INSERT INTO agent_checkpoints (session_id, turn, history, created_at) VALUES (?,?,?,?)')
        .run(s.id, 1, JSON.stringify({ schemaVersion: 99, messages: [{ role: 'user', content: 'unknown' }] }), Date.now());
      assert.equal(store.loadCheckpoint(s.id), undefined);
      assert.equal(store.loadCheckpoint(s.id), undefined);
    } finally {
      cleanup();
    }
  });

  test('超过默认保留期的 checkpoint 不可恢复并会清理副作用账本', () => {
    const { store, cleanup } = newStore();
    try {
      const s = store.createSession('m');
      store.saveCheckpoint(s.id, 1, [{ role: 'user', content: 'expired' }], 'expired-run');
      store.claimToolEffect('expired-run', 'effect');
      (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db
        .prepare('UPDATE agent_checkpoints SET created_at = ? WHERE session_id = ?')
        .run(Date.now() - Store.CHECKPOINT_RETENTION_MS - 1, s.id);
      assert.equal(store.loadCheckpoint(s.id), undefined);
      assert.equal(store.hasPendingToolEffects('expired-run'), false);
    } finally {
      cleanup();
    }
  });

  test('checkpoint 保留期可配置并在 Store 重开后按新策略恢复', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-retention-'));
    const dbPath = join(root, 'retention.db');
    const first = new Store(dbPath, { checkpointRetentionMs: 2 * 24 * 60 * 60 * 1000 });
    const s = first.createSession('m');
    first.saveCheckpoint(s.id, 1, [{ role: 'user', content: 'kept' }]);
    (first as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db
      .prepare('UPDATE agent_checkpoints SET created_at = ? WHERE session_id = ?')
      .run(Date.now() - 24 * 60 * 60 * 1000, s.id);
    first.close();
    const reopened = new Store(dbPath, { checkpointRetentionMs: 2 * 24 * 60 * 60 * 1000 });
    try {
      assert.equal(reopened.loadCheckpoint(s.id)?.history[0]?.content, 'kept');
    } finally {
      reopened.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('模型路由画像写入模型表并在 Store 重开后保留', () => {
    const { store, cleanup } = newStore();
    try {
      store.upsertModel({
        providerId: 'p',
        modelId: 'm',
        vision: 1,
        tools: 1,
        reasoning: 0,
        latencyMs: 120,
        privacyTier: 'local',
        riskLevel: 'low',
      });
      const row = store.listModels('p')[0];
      assert.equal(row?.latencyMs, 120);
      assert.equal(row?.privacyTier, 'local');
      assert.equal(row?.riskLevel, 'low');
    } finally {
      cleanup();
    }
  });

  test('模型目录批量写入事务失败时整体回滚', () => {
    const { store, cleanup } = newStore();
    try {
      assert.throws(() =>
        store.upsertModels([
          { providerId: 'p', modelId: 'good', vision: 1 },
          { providerId: 'p', modelId: null as unknown as string, vision: 1 },
        ]),
      );
      assert.deepEqual(store.listModels(), [], '第二行失败时第一行也必须回滚');
    } finally {
      cleanup();
    }
  });

  test('Provider 乐观版本校验拒绝陈旧写入并保留最新值', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-concurrent-'));
    const dbPath = join(root, 'concurrent.db');
    const first = new Store(dbPath);
    const second = new Store(dbPath);
    try {
      first.upsertProvider({ id: 'p', label: 'P', baseUrl: 'https://x.example', apiKey: 'k', model: 'm' });
      const snapshot = second.getProvider('p')!;
      first.upsertProvider({
        id: 'p',
        label: 'P1',
        baseUrl: 'https://x.example',
        apiKey: 'k',
        model: 'm',
        expectedUpdatedAt: snapshot.updatedAt,
      });
      assert.throws(
        () =>
          second.upsertProvider({
            id: 'p',
            label: 'stale',
            baseUrl: 'https://x.example',
            apiKey: 'k',
            model: 'm',
            expectedUpdatedAt: snapshot.updatedAt,
          }),
        (error: unknown) => error instanceof ConcurrentStoreWriteError && error.code === 'concurrent_write',
      );
      assert.equal(first.getProvider('p')?.label, 'P1');
    } finally {
      first.close();
      second.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

describe('Store api_key 加密存储（R1）', () => {
  const KEY = Buffer.from('ab'.repeat(32), 'hex'); // 32 字节
  const OTHER_KEY = Buffer.from('cd'.repeat(32), 'hex');

  test('带主密钥：落库为密文、读取解密还原（每行加密随机化）', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-sec-'));
    try {
      const store = new Store(join(root, 'sec.db'), { secretKey: KEY });
      store.upsertProvider({ id: 'p1', label: 'P', baseUrl: 'https://x.example', apiKey: 'sk-secret-123', model: 'm' });
      assert.equal(store.getProvider('p1')?.apiKey, 'sk-secret-123', '读取应解密还原');

      // 直查原始表（无密钥的只读 Store）：密文落库
      const raw = new Store(join(root, 'sec.db'));
      try {
        assert.equal(isEncrypted(raw.getProvider('p1')?.apiKey ?? ''), true, 'DB 中应为密文');
        assert.notEqual(raw.getProvider('p1')?.apiKey, 'sk-secret-123');
      } finally {
        raw.close();
      }
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('自动迁移：已有明文 api_key 在带主密钥启动时加密（幂等）', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-mig-'));
    try {
      const plain = new Store(join(root, 'mig.db'));
      plain.upsertProvider({ id: 'p1', label: 'P', baseUrl: 'https://x.example', apiKey: 'sk-legacy', model: 'm' });
      plain.close();

      const migrated = new Store(join(root, 'mig.db'), { secretKey: KEY });
      assert.equal(migrated.getProvider('p1')?.apiKey, 'sk-legacy', '迁移后可解密读取');
      const readBack = new Store(join(root, 'mig.db'));
      try {
        assert.equal(isEncrypted(readBack.getProvider('p1')?.apiKey ?? ''), true, '落库已为密文');
      } finally {
        readBack.close();
      }
      migrated.close();

      const again = new Store(join(root, 'mig.db'), { secretKey: KEY });
      try {
        assert.equal(again.getProvider('p1')?.apiKey, 'sk-legacy', '重复迁移幂等');
      } finally {
        again.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('密钥不符：解密失败返回空 key（Provider 不可用但不崩服务）', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-key-'));
    try {
      const store = new Store(join(root, 'k.db'), { secretKey: KEY });
      store.upsertProvider({ id: 'p1', label: 'P', baseUrl: 'https://x.example', apiKey: 'sk-x', model: 'm' });
      store.close();

      const other = new Store(join(root, 'k.db'), { secretKey: OTHER_KEY });
      assert.equal(other.getProvider('p1')?.apiKey, '', '密钥不符解密失败置空');
      other.close();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('用途隔离：v2 密文按 provider id 派生，不能跨用途解密', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-purpose-'));
    try {
      const providerKey = `sk-purpose-${'test-value'}`;
      const store = new Store(join(root, 'purpose.db'), { secretKey: KEY });
      store.upsertProvider({ id: 'p1', label: 'P1', baseUrl: 'https://x.example', apiKey: providerKey, model: 'm' });
      store.close();
      const raw = new Store(join(root, 'purpose.db'));
      try {
        const blob = raw.getProvider('p1')?.apiKey ?? '';
        assert.equal(isPurposeEncrypted(blob), true);
        assert.equal(secretPurpose(blob), 'provider:p1');
        assert.equal(decryptPurposeSecret(blob, KEY, 'provider:p1'), providerKey);
        assert.throws(() => decryptPurposeSecret(blob, KEY, 'provider:p2'), /用途不匹配/);
      } finally {
        raw.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test('encryptSecret/decryptSecret 密码学往返（GCM：每次 IV 随机）', () => {
    const KEY1 = KEY;
    const blob = encryptSecret('hello-凭据', KEY1);
    assert.equal(isEncrypted(blob), true);
    assert.equal(blob.startsWith('v1:'), true);
    assert.equal(decryptSecret(blob, KEY1), 'hello-凭据');
    assert.notEqual(encryptSecret('hello-凭据', KEY1), blob, '相同明文两次加密密文不同');
  });
});

describe('OPS-01 会话租户作用域', () => {
  test('列表、读取、批量删除均按 tenantId 隔离', () => {
    const { store, cleanup } = newStore();
    try {
      const a = store.createSession('m', '', 'tenant-a');
      const b = store.createSession('m', '', 'tenant-b');
      const d = store.createSession('m');
      assert.deepEqual(
        store.listSessions('tenant-a').map((s) => s.id),
        [a.id],
      );
      assert.deepEqual(
        store.listSessions('tenant-b').map((s) => s.id),
        [b.id],
      );
      assert.deepEqual(
        store.listSessions('default').map((s) => s.id),
        [d.id],
      );
      assert.equal(store.getSession(a.id, 'tenant-b'), undefined);
      assert.equal(store.getSession(a.id, 'tenant-a')?.id, a.id);
      assert.equal(store.deleteSessions([a.id], 'tenant-b'), 0, '跨租户删除必须无效');
      assert.equal(store.getSession(a.id, 'tenant-a')?.id, a.id, '跨租户删除后原会话仍在');
      assert.equal(store.deleteSessions([a.id], 'tenant-a'), 1);
      assert.equal(store.getSession(a.id, 'tenant-a'), undefined);
    } finally {
      cleanup();
    }
  });

  test('统计聚合按租户过滤', () => {
    const { store, cleanup } = newStore();
    try {
      const a = store.createSession('m', '', 'tenant-a');
      store.createSession('m', '', 'tenant-b');
      store.addMessage({ sessionId: a.id, role: 'user', content: 'hello' });
      assert.equal(store.statsOverview('tenant-a').sessions, 1);
      assert.equal(store.statsOverview('tenant-a').messages, 1);
      assert.equal(store.statsOverview('tenant-b').messages, 0);
      assert.equal(store.aggregateSessions('tenant-a')[0]?.sessionId, a.id);
      assert.equal(store.aggregateSessions('tenant-b').length, 0);
    } finally {
      cleanup();
    }
  });

  test('会话列表与单条详情补水同一条最后可见消息', () => {
    const { store, cleanup } = newStore();
    try {
      const session = store.createSession('m');
      store.addMessage({ sessionId: session.id, role: 'user', content: '问题' });
      store.addMessage({
        sessionId: session.id,
        role: 'assistant',
        content: '过程旁白',
        toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
      });
      store.addMessage({ sessionId: session.id, role: 'tool', content: '{"ok":true}', toolCallId: 'call-1' });
      store.addMessage({ sessionId: session.id, role: 'assistant', content: '最终答复' });

      for (const listed of [store.listSessions()[0], store.listSessionsPage('default', 1)[0], store.getSession(session.id)]) {
        assert.equal(listed?.lastMsg, '最终答复');
        assert.equal(listed?.lastRole, 'assistant');
      }
    } finally {
      cleanup();
    }
  });

  test('长会话消息分页不切断工具轮，且按 user 边界向前翻页', () => {
    const { store, cleanup } = newStore();
    try {
      const session = store.createSession('长会话');
      for (let turn = 1; turn <= 3; turn += 1) {
        store.addMessage({ sessionId: session.id, role: 'user', content: `问题 ${turn}` });
        store.addMessage({
          sessionId: session.id,
          role: 'assistant',
          content: `旁白 ${turn}`,
          toolCalls: [{ id: `call-${turn}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }],
        });
        store.addMessage({ sessionId: session.id, role: 'tool', content: '{"ok":true}', toolCallId: `call-${turn}` });
        store.addMessage({ sessionId: session.id, role: 'assistant', content: `答复 ${turn}` });
      }
      const full = store.listMessages(session.id).filter((message) => message.role !== 'system');
      const pages: typeof full = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 10; guard += 1) {
        const page = store.listMessagesPage(session.id, 2, cursor ? (decodeMessageCursor(cursor) ?? undefined) : undefined);
        pages.unshift(...page.messages);
        if (!page.hasMore) break;
        cursor = page.nextCursor;
      }
      assert.deepEqual(
        pages.map((message) => message.content),
        full.map((message) => message.content),
        '逐页拼接必须还原完整消息序列',
      );
      assert.equal(pages[0]?.role, 'user', '每页应从 user 边界开始');
      assert.equal(pages.filter((message) => message.role === 'tool').length, 3, '工具结果不能被分页丢弃');
      const latest = store.listMessagesPage(session.id, 2);
      assert.equal(latest.messages.length, 4, '不足一页时也要补齐整轮工具调用');
      assert.equal(latest.messages[0]?.content, '问题 3');
    } finally {
      cleanup();
    }
  });

  test('1,000 条消息按游标向前翻完，不重复不缺口', () => {
    const { store, cleanup } = newStore();
    try {
      const session = store.createSession('长会话压力');
      const turns = 250;
      for (let turn = 1; turn <= turns; turn += 1) {
        store.addMessage({ sessionId: session.id, role: 'user', content: `问题 ${turn}` });
        store.addMessage({
          sessionId: session.id,
          role: 'assistant',
          content: `旁白 ${turn}`,
          toolCalls: [{ id: `call-${turn}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }],
        });
        store.addMessage({ sessionId: session.id, role: 'tool', content: `结果 ${turn}`, toolCallId: `call-${turn}` });
        store.addMessage({ sessionId: session.id, role: 'assistant', content: `答复 ${turn}` });
      }
      const full = store.listMessages(session.id).filter((message) => message.role !== 'system');
      const pages: typeof full = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 10; guard += 1) {
        const page = store.listMessagesPage(session.id, 200, cursor ? (decodeMessageCursor(cursor) ?? undefined) : undefined);
        pages.unshift(...page.messages);
        if (!page.hasMore) break;
        assert.ok(page.nextCursor, '还有更早消息时必须返回游标');
        cursor = page.nextCursor;
      }
      assert.equal(full.length, turns * 4);
      assert.equal(pages.length, full.length, '逐页拼接不能丢消息');
      assert.equal(new Set(pages.map((message) => message.id)).size, full.length, '逐页拼接不能重复消息');
      assert.deepEqual(
        pages.map((message) => message.id),
        full.map((message) => message.id),
        '逐页拼接必须还原完整时间线',
      );
      assert.equal(pages[0]?.role, 'user', '最早一页应从 user 开始');
      assert.equal(pages[0]?.content, '问题 1');
      assert.equal(pages.at(-1)?.role, 'assistant', '最新一页应以答复结束');
    } finally {
      cleanup();
    }
  });

  test('会话分页查询计划命中租户/工作区复合索引', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-db-plan-'));
    const dbPath = join(root, 'test.db');
    const store = new Store(dbPath);
    const raw = new Database(dbPath, { readonly: true });
    try {
      const plan = (query: { sql: string; params: Array<string | number> }): string =>
        (raw.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...query.params) as { detail: string }[]).map((row) => row.detail).join('\n');
      const projectPlan = plan(sessionListQuery({ tenantId: 'default', workspaceId: 'project-1', limit: 51 }));
      assert.match(projectPlan, /idx_sessions_tenant_workspace_order/, '项目分页必须走新的项目排序索引');
      assert.doesNotMatch(projectPlan, /TEMP B-TREE/, '项目分页不应再临时排序');
      const allPlan = plan(sessionListQuery({ tenantId: 'default', limit: 51 }));
      assert.match(allPlan, /idx_sessions_tenant_order/, '全部工作区分页必须走新的租户排序索引');
      assert.doesNotMatch(allPlan, /TEMP B-TREE/, '全部工作区分页不应再临时排序');
      assert.doesNotMatch(allPlan, /CORRELATED SCALAR SUBQUERY/, '列表 SQL 不应再带相关子查询');
      const countPlan = plan(sessionCountQuery('default', 'project-1'));
      assert.match(countPlan, /idx_sessions_tenant_workspace_order/, '项目 total 计数必须走项目索引');
      const lastMessagePlan = plan(sessionLastMessageQuery(['s1', 's2'])!);
      assert.match(lastMessagePlan, /idx_messages_session/, '最后消息查询必须走消息会话索引');
    } finally {
      raw.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
