// server/coding/askpass.ts —— 临时 GIT_ASKPASS 脚本：token 只经环境变量进入子进程，不写 args/日志/DB。
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface AskPassHandle {
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
}

const HELPER_SOURCE = `const prompt = process.argv[2] ?? '';
const token = process.env.MAHARNESS_GIT_TOKEN ?? '';
if (/username/i.test(prompt)) process.stdout.write('x-access-token\\n');
else process.stdout.write(token + '\\n');
`;

function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

export function createAskPassEnv(contextDir: string, token: string): AskPassHandle {
  const dir = join(contextDir, `.askpass-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const helper = join(dir, 'askpass.mjs');
  writeFileSync(helper, HELPER_SOURCE, { encoding: 'utf8', mode: 0o600 });
  const node = process.execPath;
  let script: string;
  if (process.platform === 'win32') {
    script = join(dir, 'askpass.cmd');
    writeFileSync(script, `@echo off\r\n"${node}" "${helper}" %*\r\n`, { encoding: 'utf8' });
  } else {
    script = join(dir, 'askpass.sh');
    writeFileSync(script, `#!/bin/sh\nexec ${shellQuote(node)} ${shellQuote(helper)} "$@"\n`, { encoding: 'utf8' });
    chmodSync(script, 0o700);
  }
  return {
    env: { GIT_ASKPASS: script, MAHARNESS_GIT_TOKEN: token },
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    },
  };
}
