import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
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

function toolBlocks(source: string): { name: string; block: string }[] {
  const out: { name: string; block: string }[] = [];
  // 只认行首的 kind 声明：文档字符串里也写着 `ctx.register({ kind: "tool", tool: {...} })`，
  // 若不加行首锚定，会把说明文字误当工具定义（并抽到没有 sideEffect 的假块）。
  const re = /^\s*kind:\s*['"]tool['"]/gm;
  let match: RegExpExecArray | null = re.exec(source);
  while (match !== null) {
    const index = match.index;
    const tail = source.slice(index, index + 1500);
    match = re.exec(source);
    const name = /name:\s*['"]([^'"]+)['"]/.exec(tail)?.[1];
    if (!name) continue;
    const start = source.indexOf('{', source.indexOf('tool:', index));
    if (start < 0) continue;
    let depth = 0;
    let end = start;
    for (; end < source.length; end++) {
      if (source[end] === '{') depth++;
      else if (source[end] === '}' && --depth === 0) break;
    }
    out.push({ name, block: source.slice(start, end + 1) });
  }
  return out;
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
