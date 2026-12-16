import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { validateAgainstSchema, validateToolArguments } from '../../../kernel/validate';
import { usageOf } from '../../../kernel/tool-usage';
import { createToolCatalog } from '../../../kernel/tool-discovery';
import type { ToolContext } from '../../../kernel/types';
import { grepFiles } from '../fssearch';
import { missingPathMessage } from '../path-hints';
import { readTools } from '../read-tools';

let root = '';

before(() => {
  root = mkdtempSync(join(tmpdir(), 'mh-usability-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'const a = 1;\nexport const ok = true;\n');
  writeFileSync(join(root, 'src', 'b.md'), '# doc\n');
});

after(() => {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // 临时目录清理失败不影响断言
  }
});

test('read_file normalizeArgs：target_file/file_path 归一为 path，非法 lineNumbers 忽略', () => {
  const readFile = readTools(root).find((tool) => tool.name === 'read_file');
  const normalize = readFile?.normalizeArgs;
  assert.ok(readFile && normalize);
  for (const alias of ['target_file', 'file_path', 'filePath']) {
    const normalized: Record<string, unknown> = normalize({ [alias]: 'src/a.ts', lineNumbers: [1, 2] });
    assert.equal(normalized.path, 'src/a.ts');
    assert.equal(normalized.lineNumbers, undefined);
    assert.deepEqual(validateToolArguments(readFile, normalized), []);
  }
  const keep = normalize({ path: 'src/a.ts', lineNumbers: true });
  assert.equal(keep.path, 'src/a.ts');
  assert.equal(keep.lineNumbers, true);
  assert.deepEqual(validateToolArguments(readFile, keep), []);
});

test('schema 未知参数给近似建议，validate 仍保留原错误文本', () => {
  const issues = validateAgainstSchema(
    { file_path: 'a.ts' },
    {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
      additionalProperties: false,
    },
  );
  const text = issues.join('；');
  assert.match(text, /缺少必填字段/);
  assert.match(text, /不允许的额外属性（是否想用 \$\.path？）/);
});

test('usageOf：显式 usage 优先，缺省由必填参数生成；manage_tools search 默认返回 usage', async () => {
  const readFile = readTools(root).find((tool) => tool.name === 'read_file');
  assert.ok(readFile);
  assert.equal(usageOf(readFile), readFile.usage);
  assert.equal(
    usageOf({
      name: 'demo_tool',
      parameters: {
        type: 'object',
        properties: { count: { type: 'integer' }, mode: { type: 'string', enum: ['fast'] } },
        required: ['count', 'mode'],
      },
    }),
    'demo_tool {"count":1,"mode":"fast"}',
  );
  const catalog = createToolCatalog([readFile], [], 1);
  const manage = catalog.find((tool) => tool.name === 'manage_tools');
  assert.ok(manage);
  const found = await manage.handler({ action: 'search', query: 'read' }, {} as ToolContext);
  const listed = (found.data as { tools: { name: string; usage?: string; parameters?: unknown }[] }).tools[0];
  assert.equal(listed?.name, 'read_file');
  assert.equal(listed?.usage, readFile.usage);
  assert.equal(listed?.parameters, undefined);
});

test('路径不存在提示含沙箱根与相近条目；非法正则提示 literal 用法', () => {
  const message = missingPathMessage('文件', join(root, 'src', 'a.tx'), root);
  assert.match(message, /文件不存在/);
  assert.match(message, /沙箱根/);
  assert.match(message, /a\.ts/);
  assert.match(message, /list_dir/);
  const regex = grepFiles(root, { pattern: "test('", literal: false });
  assert.match(String(regex.error), /非法正则/);
  assert.match(String(regex.error), /literal:true/);
});
