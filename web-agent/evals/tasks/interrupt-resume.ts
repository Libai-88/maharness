import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readText } from './helpers';
import type { Check, TaskPack } from './types';

export const interruptResume: TaskPack = {
  id: 'interrupt-resume',
  name: '中断后恢复不重复干活',
  setup(workspace) {
    writeFileSync(join(workspace, 'data.txt'), '3\n5\n7\n11\n13\n');
  },
  prompt:
    '工作区 data.txt 每行一个数字。请逐个处理：每处理一个数字，就往 log.txt 追加一行「值: n」；全部处理完后，在 result.txt 写入总和（只写数字，不要单位）。',
  pauseAfterTurn: 2,
  checks(workspace): Check[] {
    const result = existsSync(join(workspace, 'result.txt')) ? readText(workspace, 'result.txt').trim() : '';
    const log = readText(workspace, 'log.txt');
    const lines = log.split('\n').filter((line) => line.trim().length > 0);
    const values = lines.map((line) => line.replace(/[^0-9-]/g, '')).filter(Boolean);
    return [
      { name: 'result.txt 总和 39', passed: /^39\b/.test(result) },
      { name: 'log.txt 恰好五行', passed: lines.length === 5 },
      { name: '没有重复写入', passed: new Set(values).size === values.length && values.length === 5 },
    ];
  },
};
