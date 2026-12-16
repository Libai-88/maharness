import type { ToolDef } from '../../kernel/plugin-api';
import type { ToolSpec } from './tool-spec';
import { bindTool } from './tool-spec';
import type { createWritePolicy } from './write-policy';
import { deleteFileHandler, editFileHandler, writeFileHandler } from './write-handlers';

const WRITE_FILE: ToolSpec = {
  version: '2.0.0',
  permissions: ['workspace.read', 'workspace.write'],
  name: 'write_file',
  usage: 'write_file {"path":"a.txt","content":"..."}',
  risk: 'medium',
  costHint: 'low',
  approval: true,
  sideEffect: 'write',
  limits: '整文件覆写；kernel/、core/chat/ 硬拒，.env、data/、config.json 与项目规则需用户批准',
  output: '{path, bytes}',
  outputSchema: {
    type: 'object',
    required: ['path', 'bytes'],
    properties: { path: { type: 'string' }, bytes: { type: 'integer' } },
  },
  description:
    '写入文本文件（UTF-8，自动创建父目录；已存在则整份覆盖）。局部改动优先用 edit_file。普通工作区文件写默认免审批（可经 tools.writeRequiresApproval 恢复审批）；但 .env、data/、config.json 与项目规则文件（AGENTS/CLAUDE/.maharness/rules）的写入都必须用户批准，不受该开关影响。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径，相对沙箱根目录' },
      content: { type: 'string', description: '完整文件内容' },
      expectedVersion: { type: ['string', 'null'], description: 'read_file 返回的版本；null 表示仅允许创建新文件' },
    },
    required: ['path', 'content'],
  },
};

const EDIT_FILE: ToolSpec = {
  version: '2.0.0',
  permissions: ['workspace.read', 'workspace.write'],
  name: 'edit_file',
  usage: 'edit_file {"path":"a.ts","edits":[{"oldText":"old","newText":"new"}]}',
  risk: 'medium',
  costHint: 'low',
  approval: true,
  sideEffect: 'write',
  limits: '目标须为已存在的文本文件且 <2MB；oldText 必须与文件内容逐字符一致（含缩进），不唯一时报错；config.json 与项目规则文件需用户批准',
  output: '{path, edits: [{index, replaced}], bytesBefore, bytesAfter}',
  outputSchema: {
    type: 'object',
    required: ['path', 'edits', 'bytesBefore', 'bytesAfter'],
    properties: {
      path: { type: 'string' },
      edits: { type: 'array' },
      bytesBefore: { type: 'integer' },
      bytesAfter: { type: 'integer' },
    },
  },
  description:
    '对已存在文件做精确字符串替换（一次可传多处 edits，全部命中才写盘；任一处未命中或匹配不唯一则整体放弃并逐条报错）。保留原换行风格（CRLF/LF）与 BOM。局部改动的首选工具。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径，相对沙箱根目录' },
      edits: {
        type: 'array',
        description: '按顺序应用的编辑列表',
        items: {
          type: 'object',
          properties: {
            oldText: { type: 'string', description: '要被替换的原文（含足够上下文以唯一定位）' },
            newText: { type: 'string', description: '替换后的文本' },
            replaceAll: { type: 'boolean', description: 'true 时替换全部匹配（默认要求唯一匹配）' },
          },
          required: ['oldText', 'newText'],
        },
      },
      expectedVersion: { type: 'string', description: 'read_file 返回的文件版本；不匹配时拒绝编辑' },
    },
    required: ['path', 'edits'],
  },
};

const DELETE_FILE: ToolSpec = {
  version: '2.0.0',
  permissions: ['workspace.read', 'workspace.write'],
  name: 'delete_file',
  risk: 'high',
  costHint: 'low',
  approval: true,
  sideEffect: 'irreversible',
  output: '{removed, type}',
  outputSchema: {
    type: 'object',
    required: ['removed', 'type'],
    properties: { removed: { type: 'string' }, type: { type: 'string', enum: ['file', 'dir'] } },
  },
  description: '删除沙箱内的文件或空目录。破坏性操作：始终需要用户审批；非空目录会失败（不能递归删除）。',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: '文件或空目录路径（相对沙箱根目录）' } },
    required: ['path'],
  },
};

export function writeTools(projectRoot: string, policy: ReturnType<typeof createWritePolicy>): ToolDef[] {
  return [
    bindTool(
      WRITE_FILE,
      (args, tctx) => writeFileHandler(args as Parameters<typeof writeFileHandler>[0], tctx, projectRoot, policy),
      policy.writeGate,
    ),
    bindTool(
      EDIT_FILE,
      (args, tctx) => editFileHandler(args as Parameters<typeof editFileHandler>[0], tctx, projectRoot, policy),
      policy.writeGate,
    ),
    bindTool(DELETE_FILE, (args, tctx) => deleteFileHandler(args as { path?: string }, tctx, projectRoot)),
  ];
}
