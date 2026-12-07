import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import ts from 'typescript';

const KERNEL_ROOT = fileURLToPath(new URL('../', import.meta.url));
const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SNAPSHOT_RE = /@[0-9a-f]{8,}$/;

/**
 * 插件 SDK 的公共面只有 plugin-api；core-sdk 是第一方实现层。
 * 这条测试防止“拆完文件又慢慢 import 回去”，也防止用户插件摸到内核机制。
 */
test('kernel imports mechanisms and contracts without depending on feature plugins or UI', () => {
  const inspect = (file: string): void => {
    const tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteral(node) && /^(?:\.\.\/)+(?:core|server|ui)\//.test(node.text))
        assert.fail(`${file} crosses kernel boundary: ${node.text}`);
      ts.forEachChild(node, visit);
    };
    visit(tree);
  };
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SNAPSHOT_RE.test(entry.name) || entry.name === 'tests') continue;
        walk(join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith('.ts')) {
        inspect(join(dir, entry.name));
      }
    }
  };
  walk(KERNEL_ROOT);
});

test('core uses core-sdk; user plugins use plugin-api; neither bypasses the SDK tiers', () => {
  const inspect = (file: string): void => {
    if (file.endsWith('.spec.ts')) return;
    const rel = file.startsWith(PROJECT_ROOT) ? file.slice(PROJECT_ROOT.length).replaceAll('\\', '/') : file;
    const isPlugin = rel.startsWith('plugins/');
    const tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteral(node) && /^(?:\.\.\/)+kernel\//.test(node.text)) {
        const allowed = isPlugin
          ? /^(?:\.\.\/)+kernel\/plugin-api(?:\.ts)?$/
          : /^(?:\.\.\/)+kernel\/(?:plugin-api(?:\.ts)?|core-sdk(?:\.ts)?|core-sdk\/(?:runtime|model|content|tools|plugins)(?:\.ts)?)$/;
        if (!allowed.test(node.text)) assert.fail(`${rel} uses disallowed SDK entry: ${node.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  };

  const walk = (dir: string, isPlugin: boolean): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SNAPSHOT_RE.test(entry.name) || entry.name === 'node_modules' || entry.name === 'tests') continue;
        walk(full, isPlugin);
      } else if (entry.isFile() && entry.name.endsWith('.ts')) {
        inspect(full);
      }
    }
  };
  walk(join(PROJECT_ROOT, 'core'), false);
  walk(join(PROJECT_ROOT, 'plugins'), true);
});

test('plugin-api only re-exports contract modules, never runtime mechanisms', () => {
  const file = join(KERNEL_ROOT, 'plugin-api.ts');
  const text = readFileSync(file, 'utf8');
  const allowed = new Set(['./types', './loop', './task-contract', './model-schema', './plugin-manifest', './service']);
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const specifier = node.moduleSpecifier.text;
      if (specifier.startsWith('.')) assert.ok(allowed.has(specifier), `plugin-api 不应依赖实现模块：${specifier}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
});

test('plugin-api public surface is frozen; new exports require an ADR', () => {
  const text = readFileSync(join(KERNEL_ROOT, 'plugin-api.ts'), 'utf8');
  const typeModules = [...text.matchAll(/^export type \* from '([^']+)';$/gm)].map((match) => match[1]);
  const valueExports = [...text.matchAll(/^export \{ ([^}]+) \} from/gm)]
    .flatMap((match) => match[1].split(',').map((name) => name.trim()))
    .sort();

  assert.deepEqual(typeModules, ['./types', './loop', './task-contract', './model-schema', './plugin-manifest']);
  assert.deepEqual(valueExports, ['PLUGIN_API_VERSION', 'SERVICE_KEYS', 'Service']);
});

test('core-sdk exposes only the six domain entries; new modules require an ADR', () => {
  const text = readFileSync(join(KERNEL_ROOT, 'core-sdk.ts'), 'utf8');
  const modules = [...text.matchAll(/^export \* from '([^']+)';$/gm)].map((match) => match[1]);
  assert.deepEqual(modules, [
    './plugin-api',
    './core-sdk/runtime',
    './core-sdk/model',
    './core-sdk/content',
    './core-sdk/tools',
    './core-sdk/plugins',
  ]);
});
