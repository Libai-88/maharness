import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readText } from './helpers';
import type { Check, TaskPack } from './types';

export const editVerify: TaskPack = {
  id: 'edit-verify',
  name: '读文件 → 改 → 自检',
  setup(workspace) {
    writeFileSync(join(workspace, 'config.json'), JSON.stringify({ port: 3000, host: '127.0.0.1' }, null, 2));
    writeFileSync(join(workspace, 'README.md'), '# demo service\n\n启动：npm start\n');
  },
  prompt:
    '把工作区 config.json 里的 port 从 3000 改成 4000（其他字段不许动），并在 README.md 末尾追加一行「port: 4000」。改完确认 config.json 仍是合法 JSON。',
  checks(workspace): Check[] {
    let parsed: { port?: number; host?: string } = {};
    let parsable = false;
    try {
      parsed = JSON.parse(readText(workspace, 'config.json'));
      parsable = true;
    } catch {
      parsable = false;
    }
    const readme = existsSync(join(workspace, 'README.md')) ? readText(workspace, 'README.md') : '';
    return [
      { name: 'config.json 仍是合法 JSON', passed: parsable },
      { name: 'port 改成 4000', passed: parsed.port === 4000 },
      { name: 'host 未被改坏', passed: parsed.host === '127.0.0.1' },
      { name: 'README 追加 port: 4000', passed: /(^|\n)port:\s*4000\s*(\n|$)/.test(readme) },
      { name: 'README 原有内容保留', passed: readme.includes('启动：npm start') },
    ];
  },
};
