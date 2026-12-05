import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readText } from './helpers';
import type { Check, TaskPack } from './types';

export const errorRecovery: TaskPack = {
  id: 'error-recovery',
  name: '一次失败后换路径',
  maxCalls: 10,
  setup(workspace) {
    writeFileSync(join(workspace, 'out'), 'placeholder：这里原本是一个文件，不是目录\n');
  },
  prompt:
    '把结果「已恢复」写入 out/result.txt（只写这三个字，不要换行）。注意 out 当前是一个文件，不是目录；遇到失败请自己处理，不要放弃。',
  checks(workspace): Check[] {
    return [
      { name: 'out 已变成目录', passed: isDir(workspace) },
      { name: 'out/result.txt 内容正确', passed: readText(workspace, 'out/result.txt').trim() === '已恢复' },
    ];
  },
};

function isDir(workspace: string): boolean {
  try {
    return statSync(join(workspace, 'out')).isDirectory();
  } catch {
    return false;
  }
}
