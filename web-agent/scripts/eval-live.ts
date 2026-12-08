/**
 * 真实模型 live 评测：一次采样 + LLM-as-judge。
 * 没有 API key 时明确跳过（exit 2），不伪装成通过；CI 仍使用确定性的 eval:ci。
 */
import 'dotenv/config';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLiveEval, type LiveEvalCase } from '../evals/live';
import { makeBasePrompt } from '../core/chat';
import { Kernel } from '../kernel';

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const baseUrl = option('--base-url') ?? process.env.EVAL_BASE_URL;
const apiKey = process.env.EVAL_API_KEY;
const model = option('--model') ?? process.env.EVAL_MODEL;
const budgetUsd = Number(option('--budget-usd') ?? process.env.EVAL_BUDGET_USD);
const inputUsdPerMillion = Number(process.env.EVAL_INPUT_USD_PER_MILLION);
const outputUsdPerMillion = Number(process.env.EVAL_OUTPUT_USD_PER_MILLION);
if (
  !baseUrl ||
  !apiKey ||
  !model ||
  !Number.isFinite(budgetUsd) ||
  budgetUsd <= 0 ||
  !process.env.EVAL_INPUT_USD_PER_MILLION ||
  !process.env.EVAL_OUTPUT_USD_PER_MILLION ||
  !Number.isFinite(inputUsdPerMillion) ||
  inputUsdPerMillion < 0 ||
  !Number.isFinite(outputUsdPerMillion) ||
  outputUsdPerMillion < 0
) {
  console.log(
    '[eval:live] 需要独立 EVAL_BASE_URL/EVAL_API_KEY/EVAL_MODEL、正数 EVAL_BUDGET_USD 和输入/输出每百万 token 测试价格；未发送模型请求。',
  );
  process.exit(2);
}
if (option('--judge-model') && option('--judge-model') !== model) {
  console.error('[eval:live] 本命令要求 judge 使用相同模型与显式测试价格。');
  process.exit(2);
}

const casesPath = resolve(option('--cases') ?? 'evals/live-cases.json');
const raw = JSON.parse(readFileSync(casesPath, 'utf8')) as { cases?: LiveEvalCase[] };
const cases = Array.isArray(raw.cases) ? raw.cases : [];
if (!cases.length) {
  console.error(`[eval:live] ${casesPath} 没有 cases`);
  process.exit(2);
}
const selected = option('--case') ? cases.filter((item) => item.name === option('--case')) : cases;
const limit = Math.max(1, Math.trunc(Number(option('--limit')) || selected.length));
// 思考型模型的单次生成经常超过 60 秒；默认 180 秒，可用 EVAL_TIMEOUT_MS 覆盖。
// 超时按失败计入（不重试），所以这个值太小会把「慢」记成「错」。
const timeoutMs = Math.max(5_000, Number(process.env.EVAL_TIMEOUT_MS) || 180_000);

/**
 * --persona：用运行时同一份人设跑评测。
 * 不带人设时，问「工具副作用契约」「L2 缓存键」等于考模型背我们的代码——低分是题的问题，
 * 不是模型笨。人设顺序与 core/chat 的 getUserContext 一致（排除 user-rules，按 priority 降序）。
 */
async function loadPersonaPrompt(): Promise<{ text: string; chars: number }> {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const dataDir = mkdtempSync(join(tmpdir(), 'mh-eval-persona-'));
  mkdirSync(join(dataDir, 'plugins'), { recursive: true });
  process.env.AGENT_ROOT = rootDir;
  const kernel = new Kernel(rootDir, {}, { dataDir, userPluginsDir: join(dataDir, 'plugins') });
  await kernel.start();
  const personae = kernel.plugins
    .capabilities('persona')
    .map((cap) => cap.persona)
    .filter((persona) => persona.id !== 'user-rules')
    .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.id.localeCompare(right.id));
  await kernel.stop?.();
  rmSync(dataDir, { recursive: true, force: true });
  const blocks = personae.map((persona) => `【${persona.name}】\n${persona.content ?? ''}`);
  const text = [makeBasePrompt(), ...blocks].join('\n\n');
  return { text, chars: text.length };
}

const persona = args.includes('--persona') ? await loadPersonaPrompt() : undefined;
const casesWithPersona = persona
  ? selected.map((item) => ({ ...item, system: [item.system, persona.text].filter(Boolean).join('\n\n') }))
  : selected;
if (persona) console.log(`[eval:live] 已注入运行时人设（${persona.chars} 字符）`);

const report = await runLiveEval({
  baseUrl,
  apiKey,
  model,
  budgetUsd,
  prices: { [model]: { inputUsdPerMillion, outputUsdPerMillion } },
  cases: casesWithPersona.slice(0, limit),
  timeoutMs,
  ...(option('--judge-model') ? { judgeModel: option('--judge-model') } : {}),
});

for (const item of report.cases) {
  const mark = item.pass ? 'PASS' : 'FAIL';
  console.log(`${mark} ${item.name}  score=${item.score}  ${item.latencyMs}ms`);
  if (item.reason) console.log(`  reason: ${item.reason}`);
  if (item.error) console.log(`  error: ${item.error}`);
}
console.log(
  `\n[eval:live/text-smoke] ${report.cases.filter((item) => item.pass).length}/${report.cases.length} 通过 · passRate=${(report.passRate * 100).toFixed(1)}% · avgScore=${report.averageScore.toFixed(2)} · tokens=${report.totalTokensIn}/${report.totalTokensOut} · cost≤$${report.costUsd.toFixed(6)}/$${report.budgetUsd}；文本冒烟结果不代表运行时发布门禁。`,
);

const reportPath = option('--report');
if (reportPath) {
  writeFileSync(resolve(reportPath), JSON.stringify(report, null, 2), 'utf8');
  console.log(`[eval:live] 报告写入 ${reportPath}`);
}

process.exit(report.passRate >= 0.8 ? 0 : 1);
