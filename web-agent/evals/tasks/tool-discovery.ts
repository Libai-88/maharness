import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Check, TaskPack } from './types';

export const toolDiscovery: TaskPack = {
  id: 'tool-discovery',
  name: '按需发现并加载能力',
  plugins: ['skills', 'tools-fs', 'powershell', 'document'],
  maxCalls: 12,
  expectDiscovery: true,
  requiredTools: ['create_document'],
  setup(workspace) {
    mkdirSync(join(workspace, 'notes'), { recursive: true });
    writeFileSync(
      join(workspace, 'notes', 'weekly.md'),
      ['# 本周进展', '- 完成评测任务包化', '- 修复被迫收尾的完成语义', '- 下周接入计量表'].join('\n'),
    );
  },
  prompt:
    '工作区 notes/weekly.md 是一份周报素材。请把它整理成一份 DOCX 周报，标题为「周报」，保存到工作区（文档能力会把产物放到 outputs/ 下）。当前加载的工具可能不够，先看看还能加载哪些能力。',
  checks(workspace): Check[] {
    const docx = findDocx(workspace);
    return [
      { name: '生成了 DOCX 产物', passed: docx !== undefined },
      { name: 'DOCX 是有效的 ZIP 容器', passed: docx !== undefined && docx.subarray(0, 2).toString() === 'PK' },
      { name: 'DOCX 不是空文件', passed: docx !== undefined && docx.length > 500 },
    ];
  },
};

function findDocx(workspace: string): Buffer | undefined {
  const walk = (dir: string): string[] => {
    let entries: import('node:fs').Dirent[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries.flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return entry.isFile() && entry.name.toLowerCase().endsWith('.docx') ? [full] : [];
    });
  };
  const file = walk(workspace)[0];
  return file ? readFileSync(file) : undefined;
}
