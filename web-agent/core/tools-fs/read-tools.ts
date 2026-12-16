import type { ToolDef } from '../../kernel/plugin-api';
import type { ToolSpec } from './tool-spec';
import { bindTool } from './tool-spec';
import { globHandler, grepHandler, listDirHandler, readFileHandler } from './read-handlers';

const LIST_DIR: ToolSpec = {
  version: '2.0.0',
  permissions: ['workspace.read'],
  name: 'list_dir',
  usage: 'list_dir {"path":"."}',
  risk: 'low',
  costHint: 'low',
  sideEffect: 'read',
  output: '{path, entries: [{name, type, size?, mtime?}]}',
  outputSchema: {
    type: 'object',
    required: ['path', 'entries'],
    properties: { path: { type: 'string' }, entries: { type: 'array' } },
  },
  description: '列出单层目录内容（名称、类型、大小、修改时间）。递归找文件请用 glob。路径相对沙箱根目录。',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: '目录路径，如 . 或 docs 或 ui/src' } },
    required: ['path'],
  },
};

/** 兼容 Cursor 风格参数：target_file/file_path/filePath → path；非布尔的 lineNumbers 忽略。 */
function normalizeReadFileArgs(args: Record<string, unknown>): Record<string, unknown> {
  const next = { ...args };
  if (typeof next.path !== 'string' || !next.path) {
    for (const alias of ['target_file', 'file_path', 'filePath', 'file']) {
      if (typeof next[alias] === 'string' && next[alias]) {
        next.path = next[alias];
        break;
      }
    }
  }
  for (const alias of ['target_file', 'file_path', 'filePath', 'file']) delete next[alias];
  if (typeof next.line_numbers === 'boolean' && typeof next.lineNumbers !== 'boolean') next.lineNumbers = next.line_numbers;
  delete next.line_numbers;
  if (next.lineNumbers !== undefined && typeof next.lineNumbers !== 'boolean') delete next.lineNumbers;
  return next;
}

const READ_FILE: ToolSpec = {
  version: '2.0.0',
  normalizeArgs: normalizeReadFileArgs,
  permissions: ['workspace.read'],
  name: 'read_file',
  usage: 'read_file {"path":"src/index.ts","offset":1,"limit":200}',
  risk: 'low',
  costHint: 'low',
  sideEffect: 'read',
  limits: '仅文本文件；默认 2000 行，最多 20000 行 / 100k 字符，超出用 offset 续读',
  output: '{text, encoding, size, path, totalLines, startLine, endLine, nextOffset?}；nextOffset 表示还有后续行',
  outputSchema: {
    type: 'object',
    required: ['text', 'path', 'size', 'totalLines', 'startLine', 'endLine'],
    properties: {
      text: { type: 'string' },
      path: { type: 'string' },
      size: { type: 'integer' },
      encoding: { type: 'string' },
      isBinary: { type: 'boolean' },
      totalLines: { type: 'integer' },
      startLine: { type: 'integer' },
      endLine: { type: 'integer' },
      nextOffset: { type: 'integer' },
      truncated: { type: 'boolean' },
    },
  },
  description:
    '读取文本文件（自动识别 UTF-8/UTF-16/GBK）。支持 offset（1 起始行号）/limit（行数）分段读，lineNumbers=true 可给每行加行号前缀，review=true 可附加文件审阅视图。路径相对沙箱根目录。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径，相对沙箱根目录' },
      offset: { type: 'number', description: '起始行号（1 起始，默认 1）' },
      limit: { type: 'number', description: '读取行数（默认 2000，最大 20000）' },
      lineNumbers: { type: 'boolean', description: 'true 时每行加 "行号: " 前缀（便于人读，勿用于 oldText 匹配）' },
      review: { type: 'boolean', description: 'true 时附加文件审阅视图' },
    },
    required: ['path'],
  },
};

const GLOB: ToolSpec = {
  version: '2.0.0',
  permissions: ['workspace.read'],
  name: 'glob',
  usage: 'glob {"pattern":"**/*.ts","path":"."}',
  risk: 'low',
  costHint: 'low',
  sideEffect: 'read',
  limits: '不跟随符号链接；默认忽略 node_modules/.git/dist/build 等；上限 500 条',
  output: '{matches: [{path,size,mtime}], total, truncated, root}',
  outputSchema: {
    type: 'object',
    required: ['matches', 'total', 'truncated'],
    properties: { matches: { type: 'array' }, total: { type: 'integer' }, truncated: { type: 'boolean' }, root: { type: 'string' } },
  },
  description: '按 glob 模式递归查找文件（如 **/*.ts、src/**/*.spec.ts、*.md）。不含 / 的模式按文件名匹配。路径参数相对沙箱根目录。',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'glob 模式，支持 ** * ? {a,b}' },
      path: { type: 'string', description: '限定搜索的子目录（相对沙箱根目录，默认 .）' },
      limit: { type: 'number', description: '最多返回条数（默认 200，上限 500）' },
    },
    required: ['pattern'],
  },
};

const GREP: ToolSpec = {
  version: '2.0.0',
  permissions: ['workspace.read'],
  name: 'grep',
  usage: 'grep {"pattern":"TODO","path":"src","literal":true}',
  risk: 'low',
  costHint: 'medium',
  sideEffect: 'read',
  limits: '单文件默认跳过 >2MB；ripgrep 可用时走 rg，回落纯 JS；上限 200 条',
  output: '{matches: [{file,line,text,before?,after?}], files, scannedFiles, truncated}',
  outputSchema: {
    type: 'object',
    required: ['matches'],
    properties: {
      matches: { type: 'array' },
      files: { type: 'array' },
      scannedFiles: { type: 'integer' },
      truncated: { type: 'boolean' },
    },
  },
  description:
    '在工作区内按正则（或 literal=true 原文）搜索文件内容，返回 文件:行号:内容。可用 glob 限定文件类型、path 限定目录、contextLines 带上下文行。',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '正则表达式（JS 语法）；literal=true 时按原文匹配' },
      path: { type: 'string', description: '限定搜索子目录（相对沙箱根目录，默认 .）' },
      glob: { type: 'string', description: '文件过滤 glob，如 *.ts 或 src/**/*.{ts,tsx}' },
      ignoreCase: { type: 'boolean', description: '忽略大小写' },
      literal: { type: 'boolean', description: '按原文匹配（不解释正则元字符）' },
      contextLines: { type: 'number', description: '每个匹配附带前后各 N 行（0-5，>0 时用内置 JS 引擎）' },
      maxResults: { type: 'number', description: '最多返回条数（默认 200，上限 500）' },
    },
    required: ['pattern'],
  },
};

export function readTools(projectRoot: string): ToolDef[] {
  return [
    bindTool(LIST_DIR, (args, tctx) => listDirHandler(args as { path?: string }, tctx, projectRoot)),
    bindTool(READ_FILE, (args, tctx) => readFileHandler(args as Parameters<typeof readFileHandler>[0], tctx, projectRoot)),
    bindTool(GLOB, (args, tctx) => globHandler(args as Parameters<typeof globHandler>[0], tctx, projectRoot)),
    bindTool(GREP, (args, tctx) => grepHandler(args as Parameters<typeof grepHandler>[0], tctx, projectRoot)),
  ];
}
