#!/usr/bin/env node
/**
 * evals/run-wave65-online-supervise.ts —— 低并发 + 样本级 infra 零容忍的在线三阶段守候监督器
 *
 * 设计动因：上游 WorkBuddy 账号出现「重登后约 2 分钟 refresh token 再次被服务端 revoked」现象。
 * 本监督器做到：
 *  1) 开跑前连续 4 次间隔 20s 真实 /chat/completions 探针全 200 才视为稳定就绪（防瞬时回光返照）；
 *  2) 默认 --concurrency 1 温和串行调用，最大限度降低上游风控/多端 token 刷新互斥；
 *  3) 完成判定精确到样本级（而非只看进程退出码）：
 *     - 阶段 A：三臂 180 样本 + 3 个消融各 60 样本 isInfraAbError 全为 0 且 overallInfraClean=true；
 *       若不干净，将本次脏目录整体改名归档（保留 401 证据、绝不混入干净分母）后回到守候循环；
 *     - 阶段 B：report.json completedClean===50 且 infraBlockedCount===0（runner 自带断点续跑只补 infra 题）；
 *     - 阶段 C：results.json 中不存在「模型网关/上游鉴权或网络基础设施错误」导致的 infra_blocked 行（断点续跑同理）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isInfraAbError, type AbArmSample } from './ab/ablation';
import type { AbArmSample as SampleShape } from './ab/metrics';
import { probeModelChat } from './model-health';

const argv = process.argv.slice(2);
const arg = (k: string, d: string): string => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : d;
};

const baseUrl = arg('--base-url', process.env.EVAL_BASE_URL || 'http://127.0.0.1:3425/v1');
const apiKey = arg('--api-key', process.env.EVAL_API_KEY || 'magpie');
const model = arg('--model', process.env.EVAL_MODEL || 'workbuddy/hy4.1-flash');
const maxTokens = arg('--max-tokens', '12288');
const concurrency = arg('--concurrency', '1');
const waitHours = Number(arg('--wait-hours', '4'));
const intervalMs = Number(arg('--interval-sec', '60')) * 1000;
const tsxCli = resolve('node_modules/tsx/dist/cli.mjs');

const outSummaryDir = resolve('evals/reports/wave65-online-final');
mkdirSync(outSummaryDir, { recursive: true });
const statusFile = join(outSummaryDir, 'supervise-status.json');
const campaignRoot = resolve('evals/reports/w65-campaign');
const officeRoot = resolve('evals/reports/bench-win-office');
const sweRoot = resolve('evals/reports/swe-bench-online');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) => console.log(`[supervise ${new Date().toISOString()}] ${msg}`);

function writeStatus(extra: Record<string, unknown>): void {
  writeFileSync(
    statusFile,
    JSON.stringify({ model, baseUrl, concurrency, updatedAt: new Date().toISOString(), ...extra }, null, 2),
    'utf8',
  );
}

function isStageAClean(): { clean: boolean; detail: string } {
  const summaryPath = join(campaignRoot, 'campaign-summary.json');
  const threeWayPath = join(campaignRoot, 'three-way', 'partial-samples.json');
  if (!existsSync(summaryPath) || !existsSync(threeWayPath)) return { clean: false, detail: '缺少汇总或三臂样本文件' };
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as { overallInfraClean?: boolean };
  const threeSamples = (JSON.parse(readFileSync(threeWayPath, 'utf8')) as { samples: SampleShape[] }).samples;
  const infra3 = threeSamples.filter((s) => isInfraAbError(s as AbArmSample)).length;
  if (threeSamples.length !== 180 || infra3 > 0) {
    return { clean: false, detail: `三臂样本数=${threeSamples.length}（期望 180），infra 样本=${infra3}` };
  }
  for (const flag of ['disableExtraGuidance', 'disableContextPreamble', 'stripToolDescriptions']) {
    const p = join(campaignRoot, `ablate-${flag}`, 'partial-samples.json');
    if (!existsSync(p)) return { clean: false, detail: `缺少消融样本 ${flag}` };
    const s = (JSON.parse(readFileSync(p, 'utf8')) as { samples: SampleShape[] }).samples;
    const inf = s.filter((x) => isInfraAbError(x as AbArmSample)).length;
    if (s.length !== 60 || inf > 0) return { clean: false, detail: `${flag} 样本数=${s.length}，infra 样本=${inf}` };
  }
  if (summary.overallInfraClean !== true) return { clean: false, detail: 'overallInfraClean 非 true' };
  return { clean: true, detail: '三臂 180 + 消融 180 样本全部零 infra' };
}

function isStageBClean(): { clean: boolean; detail: string } {
  const p = join(officeRoot, 'report.json');
  if (!existsSync(p)) return { clean: false, detail: '缺少 report.json' };
  const r = JSON.parse(readFileSync(p, 'utf8')) as { completedClean?: number; infraBlockedCount?: number };
  return r.completedClean === 50 && r.infraBlockedCount === 0
    ? { clean: true, detail: '50/50 clean' }
    : { clean: false, detail: `completedClean=${r.completedClean}, infraBlockedCount=${r.infraBlockedCount}` };
}

function isStageCClean(): { clean: boolean; detail: string } {
  const p = join(sweRoot, 'results.json');
  if (!existsSync(p)) return { clean: false, detail: '缺少 results.json' };
  const arr = JSON.parse(readFileSync(p, 'utf8')) as Array<{ outcome: string; reason?: string }>;
  const modelInfra = arr.filter(
    (r) => r.outcome === 'infra_blocked' && /模型网关\/上游鉴权或网络基础设施错误|评测异常.*401|LLM 请求失败/.test(r.reason || ''),
  );
  return modelInfra.length === 0 && arr.length === 30
    ? { clean: true, detail: '30 题全部有非模型 infra 的正式判定' }
    : { clean: false, detail: `results=${arr.length}/30，模型 infra 待重跑=${modelInfra.length}` };
}

async function probeStable(deadline: number): Promise<boolean> {
  for (;;) {
    if (Date.now() > deadline) return false;
    const p0 = await probeModelChat({ baseUrl, apiKey, model, timeoutMs: 40_000 });
    if (p0.ok) {
      log('首次探针 HTTP 200，进入连续稳定性确认（4 次 × 20s）…');
      let allOk = true;
      for (let k = 1; k < 4; k += 1) {
        await sleep(20_000);
        const pk = await probeModelChat({ baseUrl, apiKey, model, timeoutMs: 40_000 });
        if (!pk.ok) {
          log(`稳定确认第 ${k + 1}/4 次探针失败 HTTP ${pk.status}，继续守候`);
          allOk = false;
          break;
        }
      }
      if (allOk) {
        log('连续 4 次探针全部 HTTP 200，模型稳定就绪，立即开跑');
        return true;
      }
    } else {
      log(`探针未就绪 HTTP ${p0.status}，${Math.round(intervalMs / 1000)}s 后重试`);
      writeStatus({ phase: 'waiting', lastStatus: p0.status, lastDetail: p0.detail.slice(0, 200) });
    }
    await sleep(intervalMs);
  }
}

async function runChild(name: string, args: string[]): Promise<number> {
  const env = { ...process.env, EVAL_BASE_URL: baseUrl, EVAL_API_KEY: apiKey, EVAL_MODEL: model, EVAL_PROVIDER: 'openai' };
  log(`START ${name}: ${args.slice(1, 3).join(' ')}`);
  writeStatus({ phase: 'running', stage: name });
  const r = spawnSync(process.execPath, args, { cwd: process.cwd(), env, stdio: 'inherit', encoding: 'utf8' });
  log(`END ${name} exit=${r.status}`);
  return r.status ?? -1;
}

async function main(): Promise<void> {
  const deadline = Date.now() + waitHours * 3600_000;
  const done: Record<string, boolean> = { A: false, B: false, C: false };
  writeStatus({ phase: 'start', done });

  while (Date.now() < deadline) {
    // 先检查是否已完成（支持重启续接）
    done.A = isStageAClean().clean;
    done.B = isStageBClean().clean;
    done.C = isStageCClean().clean;
    if (done.A && done.B && done.C) break;
    writeStatus({ phase: 'check', done, detail: { A: isStageAClean().detail, B: isStageBClean().detail, C: isStageCClean().detail } });
    log(`当前干净进度 A=${done.A} B=${done.B} C=${done.C}，进入稳定探针确认`);

    const stable = await probeStable(deadline);
    if (!stable) break;

    if (!done.A) {
      await runChild('A-three-way-and-ablation', [
        tsxCli,
        'evals/run-wave65-suite.ts',
        '--out',
        'evals/reports/w65-campaign',
        '--concurrency',
        concurrency,
        '--max-tokens',
        maxTokens,
        '--max-calls',
        '14',
        '--timeout',
        '240000',
      ]);
      const chk = isStageAClean();
      if (!chk.clean) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const dest = resolve(`evals/reports/w65-campaign-infra-${stamp}`);
        if (existsSync(campaignRoot)) renameSync(campaignRoot, dest);
        log(`阶段 A 未达样本级干净标准（${chk.detail}），已归档脏目录至 ${dest}，回到守候循环`);
      } else {
        done.A = true;
        log('阶段 A 完成：' + chk.detail);
      }
    }

    if (!done.B) {
      await runChild('B-bench-win-office', [
        tsxCli,
        'evals/office-bench/runner.ts',
        '--base-url',
        baseUrl,
        '--api-key',
        apiKey,
        '--model',
        model,
        '--concurrency',
        concurrency,
        '--max-tokens',
        maxTokens,
        '--out',
        'evals/reports/bench-win-office',
      ]);
      const chk = isStageBClean();
      done.B = chk.clean;
      log(`阶段 B 状态：${chk.detail}`);
    }

    if (!done.C) {
      await runChild('C-swe-bench', [
        tsxCli,
        'evals/swe-bench/runner.ts',
        '--size',
        '30',
        '--seed',
        '20261230',
        '--concurrency',
        concurrency,
        '--base-url',
        baseUrl,
        '--api-key',
        apiKey,
        '--model',
        model,
        '--max-tokens',
        maxTokens,
        '--max-calls',
        '45',
        '--agent-timeout',
        '900000',
        '--out',
        'evals/reports/swe-bench-online',
        '--gold-dir',
        'evals/reports/swe-bench-gold-20261230',
      ]);
      const chk = isStageCClean();
      done.C = chk.clean;
      log(`阶段 C 状态：${chk.detail}`);
    }
  }

  done.A = isStageAClean().clean;
  done.B = isStageBClean().clean;
  done.C = isStageCClean().clean;
  const allDone = done.A && done.B && done.C;
  writeFileSync(
    join(outSummaryDir, 'supervise-result.json'),
    JSON.stringify({ model, allDone, done, finishedAt: new Date().toISOString() }, null, 2),
    'utf8',
  );
  log(allDone ? 'WAVE65_SUPERVISE_ALL_DONE' : `WAVE65_SUPERVISE_TIMEOUT partial=${JSON.stringify(done)}`);
  process.exit(allDone ? 0 : 3);
}

main().catch((err) => {
  console.error(`[supervise] FATAL ${(err as Error).stack || err}`);
  process.exit(1);
});
