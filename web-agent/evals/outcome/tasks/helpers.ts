import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createContent, type CreateSpec } from '../../../core/document/create';
import { patchContent } from '../../../core/document/patch';
import { readContent, versionOf } from '../../../core/document/read';
import type { Check } from '../../tasks/types';

export function write(workspace: string, path: string, content: string | Buffer): void {
  const target = join(workspace, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

export function read(workspace: string, path: string): string {
  try {
    return readFileSync(join(workspace, path), 'utf8');
  } catch {
    return '';
  }
}

export function readJson<T>(workspace: string, path: string): T | null {
  try {
    return JSON.parse(read(workspace, path)) as T;
  } catch {
    return null;
  }
}

export function exists(workspace: string, path: string): boolean {
  return existsSync(join(workspace, path));
}

export function sha256(workspace: string, path: string): string {
  try {
    return createHash('sha256')
      .update(readFileSync(join(workspace, path)))
      .digest('hex');
  } catch {
    return '';
  }
}

export function check(name: string, passed: boolean): Check {
  return { name, passed };
}

/** 子进程不继承测试运行器上下文，避免 `node --test` 在回归测试里被识别为嵌套测试而失真。 */
function isolatedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

/** 在工作区里执行一段 ESM 代码，返回退出码与输出，用于行为断言。 */
export function runNode(workspace: string, source: string, args: string[] = []): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source, ...args], {
    cwd: workspace,
    env: isolatedEnv(),
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
  return { ok: result.status === 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** 运行工作区里的脚本/测试文件，返回是否成功与合并输出。 */
export function runNodeFile(workspace: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, args, {
    cwd: workspace,
    env: isolatedEnv(),
    encoding: 'utf8',
    timeout: 20_000,
    windowsHide: true,
  });
  return { ok: result.status === 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

export async function writeDocx(workspace: string, path: string, spec: Omit<CreateSpec, 'format'>): Promise<void> {
  write(workspace, path, await createContent({ ...spec, format: 'docx' }));
}

export async function docxBlocks(
  workspace: string,
  path: string,
): Promise<Array<{ id: string; text: string; type: string; rows?: string[][] }>> {
  const bytes = readFileSync(join(workspace, path));
  const content = await readContent(bytes, 'docx', { limit: 200 });
  return content.blocks.map((block) => ({ id: block.id, text: block.text, type: block.type, rows: block.rows }));
}

export async function docxText(workspace: string, path: string): Promise<string> {
  return (await docxBlocks(workspace, path)).map((block) => block.text).join('\n');
}

/** 按原文精确定位并替换一个 Word 段落/单元格，保持包内其他成员不变。 */
export async function patchDocx(workspace: string, path: string, edits: Array<{ from: string; to: string }>): Promise<void> {
  const target = join(workspace, path);
  const bytes = readFileSync(target);
  const content = await readContent(bytes, 'docx', { limit: 200 });
  const patches = edits.map((edit) => {
    const block = content.blocks.find((item) => item.text === edit.from && !item.editBlockReason);
    if (!block) throw new Error(`找不到可修改的 Word 段：${edit.from}`);
    return { blockId: block.id, expected: edit.from, text: edit.to };
  });
  writeFileSync(target, await patchContent(bytes, 'docx', versionOf(bytes), patches));
}

interface FoundFile {
  path: string;
  mtime: number;
}

function walkFiles(dir: string, current: string, out: FoundFile[]): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === '.git') continue;
    const full = join(dir, name);
    const relative = current ? `${current}/${name}` : name;
    try {
      const stats = statSync(full);
      if (stats.isDirectory()) walkFiles(full, relative, out);
      else out.push({ path: relative, mtime: stats.mtimeMs });
    } catch {
      /* 读取失败的条目跳过 */
    }
  }
}

/** 某目录（缺省整个工作区）下满足条件且最近修改的文件相对路径；没有时返回空串。 */
export function latestFile(workspace: string, predicate: (relative: string) => boolean, prefix?: string): string {
  const found: FoundFile[] = [];
  walkFiles(prefix ? join(workspace, prefix) : workspace, prefix ?? '', found);
  const match = found.filter((file) => predicate(file.path)).sort((a, b) => b.mtime - a.mtime)[0];
  return match?.path ?? '';
}

export interface DeliverableDocx {
  path: string;
  blocks: Array<{ id: string; text: string; type: string; rows?: string[][] }>;
  text: string;
}

/**
 * 交付文档：maharness 的 Word 定点修订默认保留原件，把修订副本写到 outputs/。
 * 这里取工作区内最近修改的 .docx（原文件就地修改或 outputs 修订副本均可），按最终交付物判分。
 */
export async function deliverableDocx(workspace: string): Promise<DeliverableDocx | null> {
  const relative = latestFile(workspace, (path) => path.toLowerCase().endsWith('.docx'));
  if (!relative) return null;
  try {
    const blocks = await docxBlocks(workspace, relative);
    return { path: relative, blocks, text: blocks.map((block) => block.text).join('\n') };
  } catch {
    return null;
  }
}

/** 文本交付物：优先按题面文件名取工作区根文件，否则取 outputs/ 下最近生成的 Markdown 产物。 */
export function deliverableText(workspace: string, fileName: string): string {
  const direct = read(workspace, fileName);
  if (direct) return direct;
  const generated = latestFile(workspace, (path) => path.toLowerCase().endsWith('.md'), 'outputs');
  return generated ? read(workspace, generated) : '';
}

/**
 * 原件完整性：允许「就地修改」或「另存修订副本」，但不允许把原件改坏或删掉。
 * untouched 列出题面要求一字不改的段落，原件必须仍然包含它们。
 */
export async function originalDocumentSafe(workspace: string, path: string, untouched: string[]): Promise<boolean> {
  if (!exists(workspace, path)) return false;
  const blocks = await docxBlocks(workspace, path).catch(() => []);
  const texts = blocks.map((block) => block.text);
  return untouched.every((paragraph) => texts.includes(paragraph));
}

/** 解析 CSV（支持双引号包裹与逗号），用于断言表格类产物。 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') field += char;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim().length > 0));
}
