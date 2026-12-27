import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import codeIntel, { extractSymbols, extractSymbolsForFile } from '../index';

type Tool = { name: string; handler: (args: Record<string, unknown>, ctx: any) => Promise<any> };

async function removeDirWithRetry(dir: string): Promise<void> {
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (i === 19) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

function loadTools(): Map<string, Tool> {
  const tools = new Map<string, Tool>();
  (codeIntel as any).onLoad({
    register(value: any) {
      if (value.kind === 'tool') tools.set(value.tool.name, value.tool);
    },
    logger: { info() {} },
  });
  return tools;
}

describe('代码智能', () => {
  it('提取 TS/Python 顶层符号', () => {
    const symbols = extractSymbols(
      ['export function alpha() {}', 'export class Beta {}', 'export const gamma = 1;', 'def delta(): pass', 'class Epsilon: pass'].join(
        '\n',
      ),
    );
    assert.deepEqual(symbols.map((s) => s.name).sort(), ['Beta', 'Epsilon', 'alpha', 'delta', 'gamma']);
  });

  it('repo_map 与 find_symbol 在沙箱内工作', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-code-intel-'));
    try {
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(join(root, 'src', 'a.ts'), 'export function targetAlpha() {}\nexport class TargetBeta {}\n');
      writeFileSync(join(root, 'src', 'b.py'), 'def target_python():\n    pass\n');
      const tools = loadTools();
      const ctx = { sandboxRoot: root, turn: 0, cache: {}, trace: {} };
      const map = await tools.get('repo_map')!.handler({ path: '.' }, ctx);
      assert.equal(map.ok, true);
      assert.match(map.data.text, /targetAlpha/);
      assert.match(map.data.text, /target_python/);
      const found = await tools.get('find_symbol')!.handler({ name: 'target' }, ctx);
      assert.equal(found.ok, true);
      assert.ok(found.data.matches.length >= 3);
      assert.ok(found.data.matches.every((m: any) => !String(m.file).includes('node_modules')));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('TS 文件使用编译器 AST 提取，覆盖箭头常量、接口与默认类', async () => {
    const source = [
      'export const arrow = () => 1;',
      'export interface Shape { x: number }',
      'export default class Widget {}',
      'type Alias = string;',
    ].join('\n');
    const symbols = await extractSymbolsForFile(source, 'demo.ts');
    const names = symbols.map((s) => s.name).sort();
    assert.deepEqual(names, ['Alias', 'Shape', 'Widget', 'arrow']);
  });

  it('Tree-sitter 覆盖 Python / Go / Rust / C# 顶层符号', async () => {
    const cases: [string, string[]][] = [
      ['def alpha():\n    pass\nclass Beta:\n    pass\n', ['alpha', 'Beta']],
      ['package x\nfunc Gamma() {}\ntype Delta struct{}\n', ['Gamma', 'Delta']],
      ['pub fn epsilon() {}\nstruct Zeta;\n', ['epsilon', 'Zeta']],
      ['class Eta {}\n', ['Eta']],
    ];
    const exts = ['.py', '.go', '.rs', '.cs'];
    for (let i = 0; i < cases.length; i++) {
      const [source, expected] = cases[i]!;
      const symbols = await extractSymbolsForFile(source, `sample${exts[i]}`);
      assert.deepEqual(symbols.map((symbol) => symbol.name).sort(), [...expected].sort(), `ext=${exts[i]}`);
    }
  });

  it('lsp_references 与 lsp_symbols 工具经插件注册并输出受限结果', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-code-intel-lsp-'));
    const file = join(root, 'a.ts');
    const script = join(root, 'mock-lsp.mjs');
    writeFileSync(file, 'class Demo { run() {} }\nconst x = new Demo();\n');
    writeFileSync(
      script,
      `
let buf = Buffer.alloc(0);
function send(obj) { const body = Buffer.from(JSON.stringify(obj)); process.stdout.write('Content-Length: ' + body.length + '\\r\\n\\r\\n'); process.stdout.write(body); }
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const at = buf.indexOf('\\r\\n\\r\\n'); if (at < 0) return;
    const m = /Content-Length:\\s*(\\d+)/i.exec(buf.slice(0, at).toString('ascii')); if (!m) { buf = buf.slice(at + 4); continue; }
    const len = Number(m[1]); if (buf.length < at + 4 + len) return;
    const msg = JSON.parse(buf.slice(at + 4, at + 4 + len).toString('utf8')); buf = buf.slice(at + 4 + len);
    if (msg.method === 'initialize') send({ jsonrpc:'2.0', id:msg.id, result:{ capabilities:{} } });
    else if (msg.method === 'textDocument/references') send({ jsonrpc:'2.0', id:msg.id, result:[{ uri: msg.params.textDocument.uri, range:{ start:{line:1,character:6}, end:{line:1,character:9} } }] });
    else if (msg.method === 'textDocument/documentSymbol') send({ jsonrpc:'2.0', id:msg.id, result:[{ name:'Demo', kind:5, range:{ start:{line:0,character:0}, end:{line:0,character:23} }, selectionRange:{ start:{line:0,character:6}, end:{line:0,character:10} }, children:[{ name:'run', kind:6, range:{ start:{line:0,character:13}, end:{line:0,character:20} }, selectionRange:{ start:{line:0,character:13}, end:{line:0,character:16} } }] }] });
    else if (msg.method === 'shutdown') send({ jsonrpc:'2.0', id:msg.id, result:null });
    else if (msg.method === 'exit') process.exit(0);
  }
});
`,
    );
    const tools = new Map<string, Tool>();
    let dispose: (() => unknown) | undefined;
    codeIntel.onLoad({
      config: {
        get: (key: string, fallback: unknown) =>
          key === 'codeIntel.lsp' ? { mock: { command: process.execPath, args: [script], extensions: ['.ts'] } } : fallback,
      },
      effect(fn: () => unknown, makeInverse: (value: unknown) => () => unknown) {
        dispose = makeInverse(fn());
        return () => {};
      },
      register(value: any) {
        if (value.kind === 'tool') tools.set(value.tool.name, value.tool);
      },
      logger: { info() {} },
    } as any);
    try {
      const ctx = { sandboxRoot: root, turn: 0, cache: {}, trace: {} };
      const refs = await tools.get('lsp_references')!.handler({ path: 'a.ts', line: 2, character: 7 }, ctx);
      assert.equal(refs.ok, true, refs.error);
      assert.equal(refs.data.file, 'a.ts');
      assert.equal(refs.data.count, 1);
      assert.equal(refs.data.truncated, false);
      assert.deepEqual(refs.data.references, [{ file: 'a.ts', line: 2, character: 7 }]);
      const symbols = await tools.get('lsp_symbols')!.handler({ path: 'a.ts' }, ctx);
      assert.equal(symbols.ok, true, symbols.error);
      assert.deepEqual(
        symbols.data.symbols.map((symbol: any) => [symbol.name, symbol.kind, symbol.depth, symbol.line]),
        [
          ['Demo', 'class', 0, 1],
          ['run', 'method', 1, 1],
        ],
      );
      assert.equal(symbols.data.symbols[0].character, 7);
      await assert.rejects(() => tools.get('lsp_symbols')!.handler({ path: '../outside.ts' }, ctx), /路径越界/);
    } finally {
      await dispose?.();
      await removeDirWithRetry(root);
    }
  });

  it('project_diagnostics 返回项目内 TypeScript 类型错误', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-code-intel-'));
    try {
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(
        join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            skipLibCheck: true,
          },
          include: ['src/**/*.ts'],
        }),
      );
      writeFileSync(join(root, 'src', 'bad.ts'), 'export const count: string = 1;\n');
      const tools = loadTools();
      const result = await tools
        .get('project_diagnostics')!
        .handler({ path: '.', maxDiagnostics: 20 }, { sandboxRoot: root, turn: 0, cache: {}, trace: {} });
      assert.equal(result.ok, true, result.error);
      assert.ok(result.data.counts.error >= 1);
      assert.ok(result.data.diagnostics.some((item: any) => item.file === 'src/bad.ts' && item.line === 1));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
