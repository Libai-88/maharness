/**
 * scripts/persona-audit.ts —— persona 固定税审计（只读，不写业务数据）
 *
 * 用法：npm run audit:persona
 * 输出：guided 面每条 persona 的字符/token、排序后的总账；超过 6000 字符时退出码 1。
 * 目的：删改 persona 前先看清每条占多少，而不是凭感觉砍。
 */
import { Kernel } from '../kernel';
import { estimateTokens } from '../kernel/tokens';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = mkdtempSync(join(tmpdir(), 'mh-persona-'));
const userPluginsDir = join(dataDir, 'plugins');
mkdirSync(userPluginsDir, { recursive: true });
process.env.AGENT_ROOT = rootDir;

const kernel = new Kernel(rootDir, {}, { dataDir, userPluginsDir });
await kernel.start();

const withContent = process.argv.includes('--content');
const entries = kernel.plugins
  .capabilities('persona')
  .map((capability) => capability.persona)
  .map((persona) => {
    const content = persona.content ?? '';
    return {
      id: persona.id,
      name: persona.name,
      priority: persona.priority ?? 0,
      chars: content.length,
      tokens: estimateTokens(content),
      ...(withContent ? { content } : {}),
    };
  })
  .sort((left, right) => right.chars - left.chars || left.id.localeCompare(right.id));

const totalChars = entries.reduce((sum, entry) => sum + entry.chars, 0);
const totalTokens = entries.reduce((sum, entry) => sum + entry.tokens, 0);
const personaBudget = 4200;
console.log(
  JSON.stringify(
    {
      profile: 'guided',
      count: entries.length,
      totalChars,
      totalTokens,
      personaBudget,
      exceededPersonaBudget: totalChars > personaBudget,
      entries,
    },
    null,
    1,
  ),
);

await kernel.stop?.();
rmSync(dataDir, { recursive: true, force: true });
process.exit(totalChars > personaBudget ? 1 : 0);
