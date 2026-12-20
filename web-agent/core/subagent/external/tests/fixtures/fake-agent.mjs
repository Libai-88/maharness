import process from 'node:process';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
if (input.objective?.includes('slow')) await new Promise((resolve) => setTimeout(resolve, 5000));
if (input.objective?.includes('fail')) process.exit(3);
if (input.objective?.includes('garbage')) {
  process.stdout.write('not json\n');
  process.exit(0);
}
const usage = input.objective?.includes('unknown-cost') ? undefined : { inputTokens: 11, outputTokens: 7, costUsd: 0.01 };
process.stdout.write(
  `${JSON.stringify({
    answer: `${input.mode}:${input.objective}:leak:${process.env.MH_TEST_SECRET ?? ''}`,
    sessionId: 'external-session-1',
    ...(usage ? { usage } : {}),
  })}\n`,
);
