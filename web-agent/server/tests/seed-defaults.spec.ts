import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PERSONA, Store } from '../db';
import { seedDefaultPersona } from '../seed-defaults';

const roots: string[] = [];

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function tempDb(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return join(root, 'test.db');
}

describe('默认人设种子', () => {
  test('首次启动写入默认人设，重复调用保持幂等', () => {
    const dbPath = tempDb('mh-seed-default-first-');
    const store = new Store(dbPath);
    try {
      assert.equal(seedDefaultPersona(store), true);
      const persona = store.getPersona(DEFAULT_PERSONA.id);
      assert.ok(persona);
      assert.equal(persona.name, DEFAULT_PERSONA.name);
      assert.equal(persona.content, DEFAULT_PERSONA.content);
      assert.equal(persona.enabled, 1);
      assert.equal(persona.sortOrder, 0);

      assert.equal(seedDefaultPersona(store), false);
      assert.equal(store.listPersonas().length, 1);
    } finally {
      store.close();
    }
  });

  test('自定义人设不会被种子覆盖或改写', () => {
    const dbPath = tempDb('mh-seed-default-custom-');
    const store = new Store(dbPath);
    try {
      seedDefaultPersona(store);
      store.upsertPersona({ id: 'custom', name: '自定义', content: '保留这段内容', sortOrder: 1 });
      const before = store.listPersonas();

      assert.equal(seedDefaultPersona(store), false);
      assert.deepEqual(store.listPersonas(), before);
      assert.equal(store.getPersona('custom')?.content, '保留这段内容');
    } finally {
      store.close();
    }
  });

  test('编辑默认人设后重启不会被种子覆盖', () => {
    const dbPath = tempDb('mh-seed-default-restart-');
    const edited = { name: '我的默认人设', content: '重启后仍应保留', enabled: 0, sortOrder: 3 };
    let store = new Store(dbPath);
    seedDefaultPersona(store);
    store.upsertPersona({ id: DEFAULT_PERSONA.id, ...edited });
    store.close();

    store = new Store(dbPath);
    try {
      assert.equal(seedDefaultPersona(store), false);
      const persona = store.getPersona(DEFAULT_PERSONA.id);
      assert.ok(persona);
      assert.equal(persona.name, edited.name);
      assert.equal(persona.content, edited.content);
      assert.equal(persona.enabled, edited.enabled);
      assert.equal(persona.sortOrder, edited.sortOrder);
      assert.equal(store.listPersonas().length, 1);
    } finally {
      store.close();
    }
  });
});
