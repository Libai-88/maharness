import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import ts from 'typescript';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** 白名单只收"取一个错误类型判定函数"这类无编排的引用，且必须写明原因。 */
const SERVICE_IMPORT_WHITELIST: Record<string, string[]> = {};

function importsOf(file: string): string[] {
  const tree = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) && /^\.\.?\//.test(node.text)) out.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return out;
}

test('路由层不直接调用业务服务：编排必须经过 usecases（ADR 0010）', () => {
  const directory = join(ROOT, 'routes');
  for (const name of readdirSync(directory).filter((entry) => entry.endsWith('.ts'))) {
    const allowed = SERVICE_IMPORT_WHITELIST[name] ?? [];
    for (const specifier of importsOf(join(directory, name))) {
      if (!/^\.\.\/services\//.test(specifier)) continue;
      assert.ok(allowed.includes(specifier), `routes/${name} 绕过 usecases 直接依赖 ${specifier}`);
    }
  }
});

test('用例层不碰 HTTP 对象，也不直接 import 能力插件（只能经 kernel 服务接口）', () => {
  const directory = join(ROOT, 'usecases');
  for (const name of readdirSync(directory).filter((entry) => entry.endsWith('.ts'))) {
    const specifiers = importsOf(join(directory, name));
    assert.ok(!specifiers.includes('express'), `usecases/${name} 不应依赖 express`);
    for (const specifier of specifiers) {
      assert.ok(!/^\.\.\/\.\.\/core\//.test(specifier), `usecases/${name} 直接依赖能力插件：${specifier}`);
    }
  }
});

test('传输工具集中在 http/，路由不再是共享函数的定义处', () => {
  const shared = readFileSync(join(ROOT, 'routes', 'shared.ts'), 'utf8');
  assert.match(shared, /export \* from '\.\.\/http\/scope'/, 'shared.ts 应只做汇总出口');
  assert.doesNotMatch(shared, /export function sse\(/, 'sse 应位于 http/sse.ts');
  assert.doesNotMatch(shared, /export async function assertPublicHttpUrl\(/, 'SSRF 边界应位于 http/security.ts');
});

test('运行环境与路由依赖只绑定端口，不回退到完整 Store', () => {
  const runTypes = readFileSync(join(ROOT, 'run-types.ts'), 'utf8');
  assert.match(runTypes, /store:\s*RunEnvironmentStore;/);
  assert.doesNotMatch(runTypes, /\bstore:\s*Store\b/);

  const scope = readFileSync(join(ROOT, 'http', 'scope.ts'), 'utf8');
  assert.match(scope, /store:\s*RouteStore;/);
  assert.doesNotMatch(scope, /\bstore:\s*Store\b/);

  const ports = readFileSync(join(ROOT, 'store', 'ports.ts'), 'utf8');
  assert.match(ports, /export type RunEnvironmentStore = Pick</);
  assert.match(ports, /export type RouteStore = Pick</);
});

function tsFilesRecursively(directory: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && path.endsWith('.ts')) files.push(path);
    }
  };
  walk(directory);
  return files;
}

/** 抽取源码里的模块说明符：静态 import/export-from 与动态 import() 都要覆盖。 */
function moduleSpecifiers(source: string): string[] {
  const tree = ts.createSourceFile('(source)', source, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const add = (node: ts.Node | undefined): void => {
    if (node && ts.isStringLiteral(node)) out.push(node.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return out;
}

function moduleSpecifiersOf(file: string): string[] {
  return moduleSpecifiers(readFileSync(file, 'utf8'));
}

test('分层扫描器识别相对导入与动态 import，并能解析到 server/index', () => {
  const found = moduleSpecifiers("import { sse } from './sse';\nexport * from '../http/scope';\nconst lazy = import('./nested/deep');\n");
  assert.deepEqual(found.sort(), ['../http/scope', './nested/deep', './sse']);
  assert.equal(resolveModule(join(ROOT, 'routes', 'index.ts'), '../index'), join(ROOT, 'index.ts'));
});

function resolveModule(file: string, specifier: string): string | undefined {
  if (!/^\.\.?\//.test(specifier)) return undefined;
  const target = resolve(dirname(file), specifier);
  return [target, `${target}.ts`, join(target, 'index.ts')].find((candidate) => existsSync(candidate));
}

function serverRelative(file: string): string {
  return relative(ROOT, file).split(sep).join('/');
}

test('routes 递归覆盖：任何层级都不得反向导入 server/index', () => {
  const routesDir = join(ROOT, 'routes');
  const files = tsFilesRecursively(routesDir);
  assert.ok(files.includes(join(routesDir, 'index.ts')), '递归门禁应覆盖 routes/index.ts');
  const entry = join(ROOT, 'index.ts');
  for (const file of files) {
    for (const specifier of moduleSpecifiersOf(file)) {
      assert.notEqual(resolveModule(file, specifier), entry, `${serverRelative(file)} 反向导入 server/index：${specifier}`);
    }
  }
});

test('服务层不得反向导入 routes/shared（传输工具应位于 http/ 或就地定义）', () => {
  const files = tsFilesRecursively(ROOT).filter((file) => {
    const path = serverRelative(file);
    return !path.startsWith('routes/') && !path.startsWith('tests/');
  });
  assert.ok(files.includes(join(ROOT, 'automations.ts')), '递归门禁应覆盖根目录服务文件');
  const shared = join(ROOT, 'routes', 'shared.ts');
  for (const file of files) {
    for (const specifier of moduleSpecifiersOf(file)) {
      assert.notEqual(resolveModule(file, specifier), shared, `${serverRelative(file)} 反向导入 routes/shared：${specifier}`);
    }
  }
});
