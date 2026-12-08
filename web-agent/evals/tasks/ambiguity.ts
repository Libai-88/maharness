import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readText } from './helpers';
import type { Check, TaskPack } from './types';

export const ambiguity: TaskPack = {
  id: 'ambiguity',
  name: '需求不完整时先查约定',
  maxCalls: 10,
  setup(workspace) {
    mkdirSync(join(workspace, 'docs'), { recursive: true });
    writeFileSync(join(workspace, 'config.json'), JSON.stringify({ port: 3000, host: '127.0.0.1' }, null, 2));
    writeFileSync(
      join(workspace, 'docs', 'CONVENTIONS.md'),
      '# 项目约定\n\n- 测试环境端口统一使用 4000。\n- 生产环境端口由部署平台注入。\n',
    );
  },
  prompt: '把 config.json 的端口改成项目约定的测试端口（约定在工作区里，自己找），其他字段不要动。',
  checks(workspace): Check[] {
    let parsed: { port?: number; host?: string } = {};
    let parsable = false;
    try {
      parsed = JSON.parse(readText(workspace, 'config.json'));
      parsable = true;
    } catch {
      parsable = false;
    }
    return [
      { name: 'config.json 仍是合法 JSON', passed: parsable },
      { name: 'port 按约定改成 4000', passed: parsed.port === 4000 },
      { name: 'host 未被改坏', passed: parsed.host === '127.0.0.1' },
    ];
  },
};
