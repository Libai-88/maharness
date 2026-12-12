import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { Store } from '../db';
import { buildSearchMatch, SEARCH_INDEX_VERSION } from '../store/sqlite/session-search';

function tempStore(): { store: Store; root: string; dbPath: string } {
  const root = mkdtempSync(join(tmpdir(), 'mh-search-'));
  const dbPath = join(root, 'test.db');
  const store = new Store(dbPath);
  return { store, root, dbPath };
}

test('多词查询按词项 AND 组合，不要求原顺序；显式引号保留整段短语', () => {
  assert.equal(buildSearchMatch('项目 管理'), '"项 目" AND "管 理"');
  assert.equal(buildSearchMatch('管理 项目'), '"管 理" AND "项 目"');
  assert.equal(buildSearchMatch('"项目 管理"'), '"项 目 管 理"');
  assert.equal(buildSearchMatch('session search'), '"session" AND "search"');
  assert.equal(buildSearchMatch('   '), null);
  assert.equal(buildSearchMatch('!!!'), null);
});

test('会话搜索反向词序仍能命中，且单会话详情带侧栏摘要', () => {
  const { store, root } = tempStore();
  try {
    const session = store.createSession('m');
    store.addMessage({ sessionId: session.id, role: 'user', content: '项目管理和排期' });
    assert.equal(store.searchSessions('管理 项目')[0]?.sessionId, session.id);
    assert.equal(store.searchSessions('项目 管理')[0]?.sessionId, session.id);
    const detail = store.getSession(session.id);
    assert.equal(detail?.lastMsg, '项目管理和排期');
    assert.equal(detail?.lastRole, 'user');
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('会话搜索命中中文标题与可见消息，隐藏角色不入索引', () => {
  const { store, root } = tempStore();
  try {
    const projectPath = join(root, 'project');
    mkdirSync(projectPath, { recursive: true });
    const project = store.addWorkspace(projectPath, '检索项目');
    const session = store.createSession('m', '', 'default', projectPath, project.id);
    store.updateSession(session.id, { title: '项目启动会' });
    store.addMessage({ sessionId: session.id, role: 'user', content: '我们讨论了分页方案' });
    store.addMessage({ sessionId: session.id, role: 'system', content: '系统提示不应被搜索' });
    store.addMessage({ sessionId: session.id, role: 'tool', content: '工具结果不应被搜索' });

    assert.equal(store.searchSessions('项目', 'default', project.id)[0]?.sessionId, session.id);
    assert.equal(store.searchSessions('分页', 'default', project.id)[0]?.sessionId, session.id);
    assert.equal(store.searchSessions('系统', 'default', project.id).length, 0);
    assert.equal(store.searchSessions('工具', 'default', project.id).length, 0);
    assert.equal(store.searchSessions('项', 'default', project.id).length, 0, '单字不进入搜索');
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('会话搜索按租户与工作区隔离', () => {
  const { store, root } = tempStore();
  try {
    const p1Path = join(root, 'p1');
    const p2Path = join(root, 'p2');
    mkdirSync(p1Path, { recursive: true });
    mkdirSync(p2Path, { recursive: true });
    const p1 = store.addWorkspace(p1Path, '项目一');
    const p2 = store.addWorkspace(p2Path, '项目二');
    const s1 = store.createSession('m', '', 'default', p1Path, p1.id);
    const s2 = store.createSession('m', '', 'default', p2Path, p2.id);
    const other = store.createSession('m', '', 'tenant-b');
    for (const id of [s1.id, s2.id, other.id]) {
      store.addMessage({ sessionId: id, role: 'user', content: '排期确认' });
    }

    const scoped = store.searchSessions('排期', 'default', p1.id);
    assert.deepEqual(
      scoped.map((hit) => hit.sessionId),
      [s1.id],
    );
    const all = store.searchSessions('排期', 'default');
    assert.deepEqual(new Set(all.map((hit) => hit.sessionId)), new Set([s1.id, s2.id]));
    assert.equal(
      store.searchSessions('排期', 'tenant-b').some((hit) => hit.sessionId === other.id),
      true,
    );
    assert.equal(
      store.searchSessions('排期', 'default').some((hit) => hit.sessionId === other.id),
      false,
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('归档会话默认不返回，显式 includeArchived 可检索', () => {
  const { store, root } = tempStore();
  try {
    const session = store.createSession('m');
    store.addMessage({ sessionId: session.id, role: 'user', content: '归档里的排期记录' });
    store.updateSession(session.id, { archived: 1 });

    assert.equal(store.searchSessions('排期').length, 0);
    assert.equal(store.searchSessions('排期', 'default', undefined, 20, true)[0]?.sessionId, session.id);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('索引写入失败时消息主表写入一并回滚', () => {
  const { store, root, dbPath } = tempStore();
  try {
    const session = store.createSession('m');
    const raw = new Database(dbPath);
    raw.exec('DROP TABLE session_search');
    raw.close();

    assert.throws(() => store.addMessage({ sessionId: session.id, role: 'user', content: '不应留下的消息' }));
    assert.equal(store.listMessages(session.id).length, 0);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('标题/正文更新重建索引，删除会话清除索引', () => {
  const { store, root } = tempStore();
  try {
    const session = store.createSession('m');
    store.updateSession(session.id, { title: '旧标题' });
    const message = store.addMessage({ sessionId: session.id, role: 'user', content: '旧正文' });
    assert.equal(store.searchSessions('旧标题').length, 1);
    assert.equal(store.searchSessions('旧正文').length, 1);

    store.updateSession(session.id, { title: '新标题' });
    store.updateMessageContent(message.id, '新正文');
    assert.equal(store.searchSessions('旧标题').length, 0);
    assert.equal(store.searchSessions('旧正文').length, 0);
    assert.equal(store.searchSessions('新标题')[0]?.sessionId, session.id);
    assert.equal(store.searchSessions('新正文')[0]?.sessionId, session.id);

    store.clearSessionMessages(session.id);
    assert.equal(store.searchSessions('新正文').length, 0, '清空消息必须同时清掉消息索引');
    assert.equal(store.searchSessions('新标题')[0]?.sessionId, session.id, '清空消息不应影响标题索引');

    store.deleteSession(session.id);
    assert.equal(store.searchSessions('新标题').length, 0);
    assert.equal(store.searchSessions('新正文').length, 0);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('索引版本落后时重开数据库会整轮重建并写回版本', () => {
  const { store, root, dbPath } = tempStore();
  let closed = false;
  try {
    const session = store.createSession('m');
    store.addMessage({ sessionId: session.id, role: 'user', content: '版本重建消息' });
    store.close();
    closed = true;

    const raw = new Database(dbPath);
    raw.exec('DELETE FROM session_search; UPDATE session_search_state SET index_version = 1;');
    raw.close();

    const reopened = new Store(dbPath);
    try {
      assert.equal(reopened.searchSessions('版本重建')[0]?.sessionId, session.id);
      const marker = new Database(dbPath, { readonly: true });
      try {
        const state = marker.prepare('SELECT index_version AS version FROM session_search_state WHERE id = 1').get() as {
          version: number;
        };
        assert.equal(state.version, SEARCH_INDEX_VERSION);
      } finally {
        marker.close();
      }
    } finally {
      reopened.close();
    }
  } finally {
    if (!closed) store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('索引状态缺失时重开数据库会自动回填历史会话', () => {
  const { store, root, dbPath } = tempStore();
  let closed = false;
  try {
    const session = store.createSession('m');
    store.addMessage({ sessionId: session.id, role: 'user', content: '回填消息' });
    store.close();
    closed = true;

    const raw = new Database(dbPath);
    raw.exec('DELETE FROM session_search; DELETE FROM session_search_state;');
    raw.close();

    const reopened = new Store(dbPath);
    try {
      assert.equal(reopened.searchSessions('回填消息')[0]?.sessionId, session.id);
      const marker = new Database(dbPath, { readonly: true });
      try {
        assert.equal((marker.prepare('SELECT COUNT(*) AS n FROM session_search_state').get() as { n: number }).n, 1);
      } finally {
        marker.close();
      }
    } finally {
      reopened.close();
    }
  } finally {
    if (!closed) store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
