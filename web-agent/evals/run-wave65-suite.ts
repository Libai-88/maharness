/**
 * run-wave65-suite.ts —— Wave 6.5 在线 A/B 三臂对照 + 脚手架消融一键编排（串行排队，断点续跑）
 *
 * 连接信息全部来自环境变量（EVAL_BASE_URL / EVAL_API_KEY / EVAL_MODEL），不硬编码任何密钥。
 * 用法：
 *   EVAL_BASE_URL=... EVAL_API_KEY=... EVAL_MODEL=... \
 *   npx tsx evals/run-wave65-suite.ts --out evals/reports/w65-campaign [--concurrency 4] [--skip-ablation]
 */
import 'dotenv/config';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runAbSuite } from './ab/cli';
import { countInfraAbErrors, evaluateScaffoldAblation, type AblationVerdict } from './ab/ablation';
import type { AbArmSample } from './ab/metrics';
import { SCAFFOLD_ABLATION_KEYS } from './ab/scaffolds';
import { assertModelReadyForOnlineEval } from './model-health';

function argValue(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const outRoot = resolve(argValue('--out', join('evals', 'reports', 'w65-campaign')));
const concurrency = argValue('--concurrency', '4');
const maxTokens = argValue('--max-tokens', '8192');
const maxCalls = argValue('--max-calls', '14');
const caseTimeout = argValue('--timeout', '180000');
const skipAblation = process.argv.includes('--skip-ablation');
mkdirSync(outRoot, { recursive: true });

const logFile = join(outRoot, 'campaign.log');
function log(msg: string): void {
  const line = `[${new Date().toISOString()}] ${msg}`;
  appendFileSync(logFile, line + '\n', 'utf8');
  console.log(line);
}

function readSamples(dir: string, arm?: string): AbArmSample[] {
  const p = join(dir, 'partial-samples.json');
  if (!existsSync(p)) throw new Error(`缺少样本文件：${p}`);
  const raw = JSON.parse(readFileSync(p, 'utf8')) as { samples: AbArmSample[] };
  return arm ? raw.samples.filter((s) => s.arm === arm) : raw.samples;
}

function reportDir(name: string): string {
  return join(outRoot, name);
}

async function runStage(name: string, argv: string[], dir: string): Promise<void> {
  const reportPath = join(dir, 'report.json');
  const partialPath = join(dir, 'partial-samples.json');
  if (existsSync(reportPath)) {
    const r = JSON.parse(readFileSync(reportPath, 'utf8')) as { comparable?: boolean };
    const samples: AbArmSample[] = existsSync(partialPath)
      ? (JSON.parse(readFileSync(partialPath, 'utf8')) as { samples: AbArmSample[] }).samples
      : [];
    const infraCount = countInfraAbErrors(samples);
    if (r.comparable === true && infraCount === 0) {
      log(`SKIP ${name}（已有干净可比报告，infraErrors=0）`);
      return;
    }
    // 遇到模型账号掉线/网络故障污染的阶段，自动归档旧结果并整阶段重跑，绝不把 error 当真实通过率
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const fname of ['report.json', 'partial-samples.json', 'ablation-verdict.json']) {
      const fp = join(dir, fname);
      if (existsSync(fp)) {
        const { renameSync } = await import('node:fs');
        renameSync(fp, join(dir, `${fname}.infra-${stamp}.bak`));
      }
    }
    log(`RETRY ${name}（旧报告 comparable=${r.comparable}，infraErrors=${infraCount}，已归档并重跑）`);
  }
  log(`START ${name} -> ${dir}`);
  const t0 = Date.now();
  const { report } = await runAbSuite({
    argv,
    outputDir: dir,
    log: (m) => log(`${name} | ${m}`),
  });
  log(`END ${name} comparable=${report.comparable} elapsedMin=${((Date.now() - t0) / 60000).toFixed(1)}`);
}

(async () => {
  const common = [
    '--suite',
    'wave65',
    '--concurrency',
    concurrency,
    '--max-tokens',
    maxTokens,
    '--max-calls',
    maxCalls,
    '--timeout',
    caseTimeout,
  ];

  // 阶段 1：三组对照（mainloop 基线 vs mainloop-enhanced 波次机制 vs reference 极简循环）
  await assertModelReadyForOnlineEval({
    baseUrl: process.env.EVAL_BASE_URL || 'http://127.0.0.1:3425/v1',
    apiKey: process.env.EVAL_API_KEY || '',
    model: process.env.EVAL_MODEL || 'workbuddy/hy4.1-flash',
    skip: process.argv.includes('--skip-preflight'),
  });
  const threeWayDir = reportDir('three-way');
  await runStage('three-way-60x3', [...common, '--arms', 'mainloop,mainloop-enhanced,reference'], threeWayDir);
  const threeWayReport = JSON.parse(readFileSync(join(threeWayDir, 'report.json'), 'utf8'));

  // 阶段 2：对 mainloop-enhanced 的三个脚手架分别做「关掉它」消融（复用阶段 1 的 mainloop-enhanced 样本作同口径基线）
  const ablationVerdicts: AblationVerdict[] = [];
  if (!skipAblation) {
    for (const flag of SCAFFOLD_ABLATION_KEYS) {
      const dir = reportDir(`ablate-${flag}`);
      await runStage(`ablate-${flag}`, [...common, '--arms', 'mainloop-enhanced', '--ablation', flag], dir);
      const verdict = evaluateScaffoldAblation({
        arm: 'mainloop-enhanced',
        flag,
        baselineSamples: readSamples(threeWayDir, 'mainloop-enhanced'),
        ablatedSamples: readSamples(dir, 'mainloop-enhanced'),
      });
      ablationVerdicts.push(verdict);
      log(`ABLATION_VERDICT ${flag} removeCandidate=${verdict.removeCandidate} reason=${verdict.reason}`);
      writeFileSync(join(dir, 'ablation-verdict.json'), JSON.stringify(verdict, null, 2), 'utf8');
    }
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    model: threeWayReport.model,
    provider: threeWayReport.provider,
    suiteFingerprint: threeWayReport.suiteFingerprint,
    maxTokens: Number(maxTokens),
    threeWayDir,
    threeWayArms: threeWayReport.arms,
    threeWayPairwise: threeWayReport.pairwiseDelta,
    overallInfraClean: ablationVerdicts.every((v) => !v.infraBlocked),
    ablationVerdicts,
  };
  writeFileSync(join(outRoot, 'campaign-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  log('CAMPAIGN_DONE ' + join(outRoot, 'campaign-summary.json'));
})().catch((err) => {
  log('CAMPAIGN_ERROR ' + (err instanceof Error ? err.stack || err.message : String(err)));
  process.exit(1);
});
