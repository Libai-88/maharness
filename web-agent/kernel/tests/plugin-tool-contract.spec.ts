import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { createResultTool } from '../../core/chat/result-tool';

const root = join(process.cwd(), 'core');

/** 插件源码可能已按职责拆分到子目录：递归收集，跳过测试与快照目录。 */
function pluginSources(name: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'tests' || entry.name.includes('@')) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) out.push(path);
    }
  };
  walk(join(root, name));
  return out;
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur)) cur = cur.expression;
  return cur;
}

function objProp(obj: ts.ObjectLiteralExpression, key: string): ts.Expression | undefined {
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === key) return prop.initializer;
  }
  return undefined;
}

function stringLiteral(expr: ts.Expression | undefined): string | undefined {
  return expr && (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) ? expr.text : undefined;
}

/** 支持 `ctx.register({ kind: 'tool', tool: makeTool(...) })`、工厂函数返回值及多行/单行混排，避免正则错位误抽无关块。 */
function toolBlocks(source: string): { name: string; block: string }[] {
  const sourceFile = ts.createSourceFile('plugin.ts', source, ts.ScriptTarget.Latest, true);
  const functions = new Map<string, ts.Node>();
  const variables = new Map<string, ts.Expression>();
  for (const stmt of sourceFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) functions.set(stmt.name.text, stmt);
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
        const init = unwrapExpr(decl.initializer);
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) functions.set(decl.name.text, init);
        else variables.set(decl.name.text, init);
      }
    }
  }
  const fromFunction = (node: ts.Node, depth: number): ts.ObjectLiteralExpression | undefined => {
    const fn = node as ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
    const body = fn.body;
    if (!body) return undefined;
    if (!ts.isBlock(body)) {
      const expr = unwrapExpr(body);
      return ts.isObjectLiteralExpression(expr) ? expr : undefined;
    }
    for (const stmt of body.statements) {
      if (ts.isReturnStatement(stmt) && stmt.expression) return resolveToolObject(stmt.expression, depth + 1);
    }
    return undefined;
  };
  const resolveToolObject = (raw: ts.Expression, depth = 0): ts.ObjectLiteralExpression | undefined => {
    if (depth > 4) return undefined;
    const expr = unwrapExpr(raw);
    if (ts.isObjectLiteralExpression(expr)) return expr;
    if (ts.isIdentifier(expr)) {
      const fn = functions.get(expr.text);
      if (fn) return fromFunction(fn, depth);
      const v = variables.get(expr.text);
      return v ? resolveToolObject(v, depth + 1) : undefined;
    }
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
      const fn = functions.get(expr.expression.text);
      if (fn) return fromFunction(fn, depth);
    }
    return undefined;
  };
  const found = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node) && stringLiteral(objProp(node, 'kind')) === 'tool') {
      const toolExpr = objProp(node, 'tool');
      const toolObj = toolExpr ? resolveToolObject(toolExpr) : undefined;
      const name = toolObj ? stringLiteral(objProp(toolObj, 'name')) : undefined;
      if (name && toolObj) found.set(name, toolObj.getText(sourceFile));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...found.entries()].map(([name, block]) => ({ name, block }));
}

describe('内置工具副作用契约', () => {
  it('所有 core 工具声明 sideEffect（生成模板除外）', () => {
    const missing: string[] = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.includes('@')) continue;
      for (const file of pluginSources(entry.name)) {
        for (const tool of toolBlocks(readFileSync(file, 'utf8'))) {
          if (tool.name.includes('${')) continue;
          if (!/\bsideEffect\s*:/.test(tool.block)) missing.push(`${entry.name}/${tool.name}`);
        }
      }
    }
    assert.deepEqual(missing, []);
  });

  it('外部内容通道声明 contentTrust=untrusted', () => {
    const required = [
      'web_search',
      'web_fetch',
      'web_crawl',
      'read_document',
      'ocr_image',
      'ocr_pdf',
      'browser_snapshot',
      'browser_network',
      'recall_facts',
      'list_memory_blocks',
      'blackboard_get',
      'lsp_definition',
      'lsp_references',
      'lsp_symbols',
      'lsp_hover',
      'lsp_diagnostics',
      'browser_console',
    ];
    const blocks = new Map<string, string>();
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.includes('@')) continue;
      for (const file of pluginSources(entry.name)) {
        for (const tool of toolBlocks(readFileSync(file, 'utf8'))) blocks.set(tool.name, tool.block);
      }
    }
    const missing = required.filter(
      (name) =>
        !new RegExp(`name:\\s*['"]${name}['"]`).test(blocks.get(name) ?? '') ||
        !/contentTrust:\s*['"]untrusted['"]/.test(blocks.get(name) ?? ''),
    );
    assert.deepEqual(missing, []);
    assert.equal(createResultTool().contentTrust, 'untrusted');
    assert.equal(createResultTool().sideEffect, 'read');
  });

  it('长耗时工具声明独立 timeoutMs', () => {
    const required = [
      'read_document',
      'ocr_image',
      'ocr_pdf',
      'web_fetch',
      'web_crawl',
      'browser_open',
      'browser_download',
      'browser_screenshot',
      'repo_map',
      'project_diagnostics',
      'lsp_definition',
      'lsp_references',
      'lsp_symbols',
      'lsp_hover',
      'lsp_diagnostics',
      'mcp_resource_read',
      'mcp_prompt_get',
      'mcp_reconnect',
      'mcp_oauth_complete',
      'mcp_registry_search',
      'mcp_registry_install',
      'run_subagent',
      'run_review',
      'run_parallel',
      'analyze_image',
    ];
    const blocks = new Map<string, string>();
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.includes('@')) continue;
      for (const file of pluginSources(entry.name)) {
        for (const tool of toolBlocks(readFileSync(file, 'utf8'))) blocks.set(tool.name, tool.block);
      }
    }
    const missing = required.filter((name) => !/timeoutMs\s*:/.test(blocks.get(name) ?? ''));
    assert.deepEqual(missing, []);
  });

  it('所有 core 工具声明 outputSchema（生成模板除外）', () => {
    const missing: string[] = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.includes('@')) continue;
      for (const file of pluginSources(entry.name)) {
        for (const tool of toolBlocks(readFileSync(file, 'utf8'))) {
          if (tool.name.includes('${')) continue;
          if (!/\boutputSchema\s*:/.test(tool.block)) missing.push(`${entry.name}/${tool.name}`);
        }
      }
    }
    assert.deepEqual(missing, []);
  });
});
