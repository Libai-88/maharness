/**
 * SkillOpt-lite：技能训练闭环（开发期脚本，不进运行时）。
 *
 * rollout（同一题 N 次）→ 一次有界编辑 → held-out 验证门 → 接受/拒绝。
 * 产物：best_skill.md（接受时）、candidate.md、report.md、diff.txt。
 *
 * 用法：
 *   EVAL_BASE_URL=... EVAL_API_KEY=... \
 *   node --import tsx scripts/skill-train.ts --skill data/skills/<name> --task edit-verify --heldout long-context --rounds 3
 */
import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASKS } from '../evals/tasks';
import type { TaskPack } from '../evals/tasks/types';
import { runCase, type Sample } from '../evals/loop/harness';
import { targetsFromLegacyEnv } from '../evals/loop/targets';
import { buildOptimizerPrompt, parseCandidate, skillName, validateCandidate, type Trial } from '../evals/skill-train/optimizer';
import { createProvider } from '../core/chat/provider';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (flag: string) => {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const skillDir = arg('--skill');
const taskId = arg('--task') ?? 'edit-verify';
const heldoutId = arg('--heldout') ?? 'long-context';
const rounds = Math.max(1, Number(arg('--rounds')) || 3);
const baseUrl = process.env.EVAL_BASE_URL;
const apiKey = process.env.EVAL_API_KEY;
const model = (arg('--model') ?? process.env.EVAL_MODELS ?? '').split(',')[0]?.trim();
if (!skillDir || !baseUrl || !apiKey || !model) {
  console.log('[skill-train] 需要 --skill 与 EVAL_BASE_URL / EVAL_API_KEY / EVAL_MODELS（或 --model）；未发送任何请求。');
  process.exit(2);
}
const seedPath = join(resolve(skillDir), 'SKILL.md');
if (!existsSync(seedPath)) throw new Error(`找不到 ${seedPath}`);
const seed = readFileSync(seedPath, 'utf8');
const name = skillName(seed, basename(resolve(skillDir)));
const task = mustTask(taskId);
const heldout = mustTask(heldoutId);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = join(root, 'evals', 'reports', 'skill-train', stamp);
mkdirSync(output, { recursive: true });

function mustTask(id: string): TaskPack {
  const found = TASKS.find((item) => item.id === id);
  if (!found) throw new Error(`没有任务 ${id}`);
  return found;
}

const config = {
  root,
  targets: targetsFromLegacyEnv({
    baseUrl: baseUrl!,
    apiKey: apiKey!,
    models: [model!],
    provider: 'skill-train',
  }),
  requestTimeoutMs: Math.max(15_000, Number(process.env.EVAL_REQUEST_TIMEOUT_MS) || 180_000),
  maxCalls: 16,
  caseTimeoutMs: 240_000,
};
const trainingTarget = config.targets[0];
if (!trainingTarget) throw new Error('skill-train 需要一个训练目标');

function install(dir: string, markdown: string): void {
  const target = join(dir, 'runtime', 'skills', name);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, 'SKILL.md'), markdown);
}

async function rollout(markdown: string, pack: TaskPack, label: string): Promise<Trial> {
  const failures: string[] = [];
  let passed = 0;
  for (let round = 1; round <= rounds; round += 1) {
    const dir = join(output, 'rollouts', `${label}-${pack.id}-${round}`);
    const sample: Sample = await runCase(trainingTarget, pack, dir, config, (caseDir) => install(caseDir, markdown));
    if (sample.passed) passed += 1;
    else
      failures.push(
        ...sample.checks
          .filter((check) => !check.passed)
          .map((check) => `${check.name}${sample.error ? `（${sample.error.slice(0, 80)}）` : ''}`),
      );
    console.log(`${sample.passed ? 'PASS' : 'FAIL'} ${label} · ${pack.id} #${round} calls=${sample.calls}`);
  }
  return { passed, total: rounds, failures: [...new Set(failures)] };
}

async function askOptimizer(baseline: Trial): Promise<string> {
  const provider = createProvider({
    id: 'skill-train',
    baseUrl: baseUrl!,
    apiKey: apiKey!,
    model: model!,
    protocol: 'openai',
    inputPrice: 0,
    outputPrice: 0,
    requestTimeoutMs: config.requestTimeoutMs,
  });
  const prompt = buildOptimizerPrompt({
    skill: seed,
    task: task.id,
    taskPrompt: task.prompt,
    baseline,
    maxTokens: 2000,
  });
  let text = '';
  for await (const chunk of provider.chat([{ role: 'user', content: prompt }], { model: model!, temperature: 0, maxTokens: 3000 }))
    if (chunk.type === 'delta') text += chunk.text;
  return text;
}

function diff(before: string, after: string): string {
  const old = before.split('\n');
  const next = after.split('\n');
  const oldSet = new Set(old);
  const nextSet = new Set(next);
  return [
    ...old.filter((line) => !nextSet.has(line)).map((line) => `- ${line}`),
    ...next.filter((line) => !oldSet.has(line)).map((line) => `+ ${line}`),
  ].join('\n');
}

async function main(): Promise<void> {
  console.log(`[skill-train] 技能 ${name}；训练题 ${task.id}；held-out ${heldout.id}；N=${rounds}`);
  const baselineTrain = await rollout(seed, task, 'baseline-train');
  const baselineHold = await rollout(seed, heldout, 'baseline-heldout');
  const response = await askOptimizer(baselineTrain);
  writeFileSync(join(output, 'optimizer-response.txt'), response);
  const parsed = parseCandidate(response);
  if (!parsed) throw new Error('优化器没有返回合法 JSON 候选');
  writeFileSync(join(output, 'candidate.md'), parsed.skill);
  const validation = validateCandidate({ before: seed, after: parsed.skill });
  if (!validation.ok) {
    writeReport({
      baselineTrain,
      baselineHold,
      candidateTrain: undefined,
      candidateHold: undefined,
      accepted: false,
      reason: validation.reason!,
    });
    throw new Error(`候选被拒绝：${validation.reason}`);
  }
  const candidateTrain = await rollout(parsed.skill, task, 'candidate-train');
  const candidateHold = await rollout(parsed.skill, heldout, 'candidate-heldout');
  const improved = candidateTrain.passed > baselineTrain.passed;
  const heldoutOk = candidateHold.passed >= baselineHold.passed;
  const accepted = improved && heldoutOk;
  const reason = !improved
    ? `训练题未提升（${baselineTrain.passed}→${candidateTrain.passed}）`
    : !heldoutOk
      ? `held-out 回退（${baselineHold.passed}→${candidateHold.passed}）`
      : '训练题提升且 held-out 不回退';
  writeFileSync(join(output, 'diff.txt'), diff(seed, parsed.skill));
  if (accepted) writeFileSync(join(output, 'best_skill.md'), parsed.skill);
  writeReport({ baselineTrain, baselineHold, candidateTrain, candidateHold, accepted, reason });
  console.log(`[skill-train] ${accepted ? 'ACCEPTED' : 'REJECTED'}：${reason}`);
  console.log(`[skill-train] 报告：${join(output, 'report.md')}`);
  process.exit(accepted ? 0 : 1);
}

function writeReport(input: {
  baselineTrain: Trial;
  baselineHold: Trial;
  candidateTrain?: Trial;
  candidateHold?: Trial;
  accepted: boolean;
  reason: string;
}): void {
  const row = (label: string, trial?: Trial) =>
    trial ? `| ${label} | ${trial.passed}/${trial.total} | ${trial.failures.join('；') || '-'} |` : `| ${label} | - | - |`;
  writeFileSync(
    join(output, 'report.md'),
    [
      '# SkillOpt-lite 训练报告',
      '',
      `- 技能：${name}`,
      `- 训练题：${task.id}；held-out：${heldout.id}；N=${rounds}`,
      `- 模型：${model}`,
      `- 结果：${input.accepted ? '接受' : '拒绝'}（${input.reason}）`,
      '',
      '| 轮次 | 通过 | 失败原因 |',
      '| --- | --- | --- |',
      row('baseline / train', input.baselineTrain),
      row('baseline / held-out', input.baselineHold),
      row('candidate / train', input.candidateTrain),
      row('candidate / held-out', input.candidateHold),
      '',
      '候选改动见 `diff.txt`；接受时产物为 `best_skill.md`。',
      '',
    ].join('\n'),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
