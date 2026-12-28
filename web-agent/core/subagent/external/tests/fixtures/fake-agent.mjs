import process from 'node:process';
import { existsSync, mkdirSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
if (input.objective?.includes('slow')) await new Promise((resolve) => setTimeout(resolve, 5000));
const delay = /delay:(\d+)/.exec(input.objective ?? '');
if (delay) await new Promise((resolve) => setTimeout(resolve, Number(delay[1])));
if (input.objective?.includes('rate-limit')) {
  writeSync(2, '429 Too Many Requests\nRetry-After: 1\n');
  process.exit(1);
}
if (input.objective?.includes('flaky-once')) {
  const marker = join(input.workspace, '.fake-flaky-marker');
  if (!existsSync(marker)) {
    writeFileSync(marker, '1');
    process.exit(3);
  }
}
if (input.objective?.includes('fail')) process.exit(3);
if (input.objective?.includes('garbage')) {
  process.stdout.write('not json\n');
  process.exit(0);
}
if (input.mode === 'write' && !input.objective?.includes('noop')) {
  const target = (name) => join(input.workspace, name);
  const write = (name, content) => {
    mkdirSync(dirname(target(name)), { recursive: true });
    writeFileSync(target(name), content);
  };
  if (input.objective?.includes('edit')) {
    write('a.txt', 'hello\nworld\n');
    write('nested/new.txt', 'new file\n');
  }
  if (input.objective?.includes('delete')) rmSync(target('old.txt'), { force: true });
}
const usage = input.objective?.includes('unknown-cost')
  ? undefined
  : { inputTokens: 11, outputTokens: 7, costUsd: input.objective?.includes('costly') ? 0.05 : 0.01 };
const answer = input.objective?.includes('echo-session')
  ? String(input.sessionId ?? 'none')
  : `${input.mode}:${input.objective}:leak:${process.env.MH_TEST_SECRET ?? ''}`;
process.stdout.write(
  `${JSON.stringify({
    answer,
    sessionId: 'external-session-1',
    ...(usage ? { usage } : {}),
  })}\n`,
);
