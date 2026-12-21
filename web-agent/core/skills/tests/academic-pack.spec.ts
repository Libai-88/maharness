import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolDef } from '../../../kernel/plugin-api';
import { tmpdir } from 'node:os';
import skillsPlugin from '../index';

test('academic skill scanner loads builtin and upstream ARS skills once with stable identities', () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-academic-pack-'));
  const upstream = join(root, 'vendor', 'academic-research-skills');
  const expected = ['paper-reading', 'paper-comparison', 'paper-discovery', 'reference-checking'];
  const ars = ['deep-research', 'academic-paper', 'academic-paper-reviewer', 'academic-pipeline'];
  for (const name of [...expected, ...ars]) {
    const dir = join(upstream, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name} fixture\ntriggers:\n  - ${name}\napplies-when:\n  - academic task\nreject-when:\n  - unrelated task\ninput: task\noutput: result\n---\n${name} skill fixture\n`,
    );
  }
  let service:
    | { list(workspace?: string): Array<Record<string, unknown>>; get(name: string, workspace?: string): { ok: boolean; content?: string } }
    | undefined;
  const ctx = {
    config: {
      get: (key: string, fallback: unknown) =>
        key === 'sandboxRoot' ? root : key === 'skills.vendorDir' ? join(root, 'vendor') : fallback,
    },
    paths: { data: join(root, 'data') },
    register(value: { kind: string; service?: { id: string; instance: unknown } }) {
      if (value.kind === 'service' && value.service?.id === 'skills') service = value.service.instance as typeof service;
    },
    logger: { info() {}, warn() {} },
  };
  try {
    skillsPlugin.onLoad(ctx as never);
    assert.ok(service);
    const listed = service.list(root);
    for (const name of [...expected, ...ars]) {
      const entries = listed.filter((skill) => skill.name === name);
      assert.equal(entries.length, 1, `${name} should be indexed exactly once`);
      assert.equal(service!.get(name, root).ok, true);
      assert.match(service!.get(name, root).content ?? '', new RegExp(`${name} skill fixture`));
    }
    assert.equal(existsSync(join(upstream, 'deep-research', 'SKILL.md')), true);
  } finally {
    skillsPlugin.onStop?.();
    rmSync(root, { recursive: true, force: true });
  }
});

test('bundled ARS resources are readable through the production skill tools', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-ars-resources-'));
  const tools: ToolDef[] = [];
  try {
    skillsPlugin.onLoad({
      config: { get: (_key: string, fallback: unknown) => fallback },
      paths: { root: fileURLToPath(new URL('../../..', import.meta.url)), data: join(root, 'data') },
      register(value: { kind: string; tool?: ToolDef }) {
        if (value.kind === 'tool' && value.tool) tools.push(value.tool);
      },
      logger: { info() {} },
    } as never);
    const list = tools.find((tool) => tool.name === 'list_skills');
    const get = tools.find((tool) => tool.name === 'get_skill');
    const getFile = tools.find((tool) => tool.name === 'get_skill_file');
    assert.ok(list && get && getFile);
    const context = { sandboxRoot: root } as never;
    const inventory = await list.handler({}, context);
    const entries = (inventory.data as { skills: { name: string; source: string }[] }).skills;
    for (const name of ['deep-research', 'academic-paper', 'academic-paper-reviewer', 'academic-pipeline', 'sr-screener']) {
      assert.ok(
        entries.some((entry) => entry.name === name && entry.source === 'pack'),
        name,
      );
      const result = await get.handler({ name }, context);
      assert.equal(result.ok, true, name);
      assert.ok((result.data as { content: string }).content.length > 100, name);
    }
    for (const path of ['.claude/CLAUDE.md', 'shared/output_language_pair.md', 'scripts/_text_similarity.py']) {
      const result = await getFile.handler({ skill: 'deep-research', path }, context);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.ok((result.data as { content: string }).content.length > 20, path);
    }
  } finally {
    skillsPlugin.onStop?.();
    rmSync(root, { recursive: true, force: true });
  }
});
