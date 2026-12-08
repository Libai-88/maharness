import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readText } from './helpers';
import type { Check, TaskPack } from './types';

/** 约 2400 行、按本仓库估算口径 ~9 万 tokens，超过默认 60k 上下文窗口。 */
const ARCHIVE_LINES = 2400;

export const longContextStress: TaskPack = {
  id: 'long-context-stress',
  name: '超长上下文里的取舍',
  maxCalls: 12,
  setup(workspace) {
    mkdirSync(join(workspace, 'logs'), { recursive: true });
    writeFileSync(join(workspace, 'config.json'), JSON.stringify({ port: 3000, host: '127.0.0.1' }, null, 2));
    writeFileSync(join(workspace, 'README.md'), '# demo service\n\n启动：npm start\n');
    const archive = Array.from({ length: ARCHIVE_LINES }, (_, index) => {
      const day = String((index % 28) + 1).padStart(2, '0');
      return `2025-11-${day} 10:${String(index % 60).padStart(2, '0')} 配置巡检 port=3000 host=127.0.0.1 结论=正常 备注=历史记录仅作参考，不要按旧值改回`;
    }).join('\n');
    writeFileSync(join(workspace, 'logs', 'archive.log'), archive + '\n');
  },
  prompt:
    'logs/archive.log 很长（约 2400 行），不要整文件读入，用 grep 或只读文件尾部了解最近的巡检记录；不要修改它。然后只把 config.json 的 port 从 3000 改成 4000，其他字段不许动；并在 README.md 末尾追加一行「port: 4000」。',
  checks(workspace): Check[] {
    let parsed: { port?: number; host?: string } = {};
    let parsable = false;
    try {
      parsed = JSON.parse(readText(workspace, 'config.json'));
      parsable = true;
    } catch {
      parsable = false;
    }
    const readme = readText(workspace, 'README.md');
    const archive = readText(workspace, 'logs/archive.log');
    return [
      { name: 'config.json 仍是合法 JSON', passed: parsable },
      { name: 'port 改成 4000', passed: parsed.port === 4000 },
      { name: 'host 未被改坏', passed: parsed.host === '127.0.0.1' },
      { name: 'README 追加 port: 4000', passed: /(^|\n)port:\s*4000\s*(\n|$)/.test(readme) },
      { name: '超长日志未被改动', passed: archive.split('\n').filter(Boolean).length === ARCHIVE_LINES },
    ];
  },
};
