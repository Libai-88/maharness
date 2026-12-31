import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Kernel } from '../../kernel';
import { AgentRunner } from '../../core/chat/agent';
import { ApprovalBoard } from '../../core/chat/approvals';
import { createProvider } from '../../core/chat/provider';
import type { ProviderDef } from '../../kernel/types';
import { GitWorkspace } from '../../server/coding/git-workspace';
import { summarizeSwe, classifySweRun } from './grader';
import { PatchCheckpointGuard } from './edit-guard';
import { isSweInfraError } from './infra-error';
import { runMinimalTestGate } from './minimal-test-gate';
import { DEFAULT_SWE_SAMPLE_SIZE, DEFAULT_SWE_SEED, loadSweDataset, sampleSweStratified, toSampleEntry, toPublicTask } from './sample';
import {
  applyAuthoritativeTestPatch,
  applyPatchFile,
  cleanupSessionWorktree,
  ensureRepoCache,
  evaluateInLinkedWorktree,
  resolvePythonExe,
  runSweGrade,
  type WorktreeEnvOptions,
} from './workspace';
import type { SweGradeResult, SweInternalInstance } from './types';

export interface SweRunnerConfig {
  dataPath: string;
  outDir: string;
  size: number;
  seed: number;
  concurrency: number;
  testTimeoutMs: number;
  pythonExe: string;
  goldOnly: boolean;
  force: boolean;
  only?: string;
  env: WorktreeEnvOptions;
  online?: { baseUrl: string; apiKey: string; model: string; maxTokens: number; maxCalls: number; agentTimeoutMs: number };
  skipPreflight?: boolean;
  goldDir?: string;
}

export interface SweRowResult {
  instanceId: string;
  repo: string;
  difficulty: string;
  outcome: SweGradeResult['outcome'];
  reason: string;
  durationMs: number;
  grade?: SweGradeResult;
  gold?: SweGradeResult;
  agentStatus?: string;
  modelPatchChars?: number;
  tokens?: { input: number; output: number };
  modelTurns?: number;
  toolCalls?: number;
  minimalGateRuns?: number;
  minimalGatePassed?: boolean;
}

export function parseSweArgs(argv: string[]): Partial<SweRunnerConfig> & Record<string, string | boolean | undefined> {
  const out: Record<string, string | boolean | undefined> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[k] = next;
      i += 1;
    } else {
      out[k] = true;
    }
  }
  return out as never;
}

export function buildSweRunnerConfig(argv = process.argv.slice(2)): SweRunnerConfig {
  const a = parseSweArgs(argv);
  const s = (k: string, d: string): string => (typeof a[k] === 'string' ? (a[k] as string) : d);
  const n = (k: string, d: number): number => Number(s(k, String(d)));
  const env = {
    baseUrl: s('base-url', process.env.EVAL_BASE_URL ?? ''),
    apiKey: s('api-key', process.env.EVAL_API_KEY ?? ''),
    model: s('model', process.env.EVAL_MODEL ?? ''),
    maxTokens: n('max-tokens', 8192),
    maxCalls: n('max-calls', 40),
    agentTimeoutMs: n('agent-timeout', 600_000),
  };
  const defaultTempBase = existsSync('D:/Temp') ? 'D:/Temp' : tmpdir();
  const defaultCache = join(defaultTempBase, 'swe-bench-cache');
  return {
    dataPath: s('data', join(defaultTempBase, 'swe-bench-verified-all.json')),
    outDir: resolve(s('out', 'evals/reports/swe-bench')),
    size: n('size', DEFAULT_SWE_SAMPLE_SIZE),
    seed: n('seed', DEFAULT_SWE_SEED),
    concurrency: n('concurrency', 2),
    testTimeoutMs: n('test-timeout', 180_000),
    pythonExe: resolvePythonExe(s('python', '')),
    goldOnly: Boolean(a['gold-only']),
    force: Boolean(a.force),
    only: typeof a.only === 'string' ? a.only : undefined,
    env: {
      cacheRoot: s('cache', defaultCache),
      codingRoot: join(s('cache', defaultCache), 'worktrees'),
      pythonExe: resolvePythonExe(s('python', '')),
      testTimeoutMs: n('test-timeout', 180_000),
    },
    online: env.baseUrl && env.model ? env : undefined,
    skipPreflight: Boolean(a['skip-preflight']),
    goldDir: typeof a['gold-dir'] === 'string' ? a['gold-dir'] : undefined,
  };
}

function runGoldInFreshWorktree(inst: SweInternalInstance, opts: WorktreeEnvOptions): SweGradeResult {
  const started = Date.now();
  let gw: GitWorkspace | null = null;
  let session: import('./workspace').WorktreeSessionHandle | null = null;
  try {
    mkdirSync(opts.codingRoot, { recursive: true });
    gw = new GitWorkspace(opts.codingRoot, join(opts.codingRoot, '.nohooks'));
    const repoDir = ensureRepoCache(inst.repo, opts);
    const hex = createHash('sha1').update(`${inst.instanceId}:gold:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 16);
    const sessionId = `cs_${hex}`;
    const branch = `swe-gold-${hex}`;
    const { worktreePath, contextDir } = gw.createWorktree(repoDir, sessionId, branch, inst.baseCommit);
    session = { id: sessionId, workspacePath: repoDir, worktreePath, branch, contextDir };
    const codeApply = applyPatchFile(worktreePath, inst.patch, 'gold');
    const testApply = codeApply.ok ? applyAuthoritativeTestPatch(worktreePath, inst.baseCommit, inst.testPatch) : codeApply;
    if (!testApply.ok) {
      return classifySweRun({
        patchApplyOk: false,
        patchApplyError: testApply.error,
        exitCode: null,
        timedOut: false,
        junitXml: '',
        stdout: '',
        stderr: '',
        failToPass: inst.failToPass,
        passToPass: inst.passToPass,
        durationMs: Date.now() - started,
      });
    }
    const graded = runSweGrade(worktreePath, inst, resolvePythonExe(opts.pythonExe), opts.testTimeoutMs ?? 180_000);
    return { ...graded, durationMs: Date.now() - started };
  } catch (err) {
    return {
      ...classifySweRun({
        patchApplyOk: false,
        patchApplyError: (err as Error).message,
        exitCode: null,
        timedOut: false,
        junitXml: '',
        stdout: '',
        stderr: '',
        failToPass: inst.failToPass,
        passToPass: inst.passToPass,
        durationMs: Date.now() - started,
      }),
      reason: `gold worktree 准备失败：${(err as Error).message.slice(0, 400)}`,
    };
  } finally {
    if (gw && session) cleanupSessionWorktree(gw, session);
  }
}

async function runAgentInLinkedWorktree(
  inst: SweInternalInstance,
  cfg: SweRunnerConfig,
): Promise<{
  patch: string;
  status: string;
  tokens: { input: number; output: number };
  infraError?: string;
  modelTurns: number;
  toolCalls: number;
  minimalGateRuns: number;
  minimalGatePassed?: boolean;
}> {
  const online = cfg.online!;
  let gw: GitWorkspace | null = null;
  let session: import('./workspace').WorktreeSessionHandle | null = null;
  let kernel: Kernel | null = null;
  try {
    mkdirSync(cfg.env.codingRoot, { recursive: true });
    gw = new GitWorkspace(cfg.env.codingRoot, join(cfg.env.codingRoot, '.nohooks'));
    const repoDir = ensureRepoCache(inst.repo, cfg.env);
    const hex = createHash('sha1').update(`${inst.instanceId}:agent:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 16);
    const sessionId = `cs_${hex}`;
    const branch = `swe-agent-${hex}`;
    const { worktreePath, contextDir } = gw.createWorktree(repoDir, sessionId, branch, inst.baseCommit);
    session = { id: sessionId, workspacePath: repoDir, worktreePath, branch, contextDir };
    const root = resolve(process.cwd());
    const dataDir = join(contextDir, 'agent-data');
    mkdirSync(dataDir, { recursive: true });
    kernel = new Kernel(root, { sandboxRoot: worktreePath }, { dataDir, userPluginsDir: dataDir, corePluginsDir: join(root, 'core') });
    for (const name of ['tools-fs', 'powershell']) {
      if (!kernel.plugins.get(name)) await kernel.plugins.register(join(root, 'core', name));
      await kernel.plugins.enable(name);
    }
    const provider: ProviderDef = createProvider({
      id: 'openai',
      baseUrl: online.baseUrl,
      apiKey: online.apiKey,
      model: online.model,
      protocol: 'openai',
    });
    const guard = new PatchCheckpointGuard({ worktreePath });
    const rawTools = kernel.plugins.tools();
    const tools = rawTools.map((def) => {
      if (def.name === 'write_file' || def.name === 'edit_file' || def.name === 'delete_file') {
        return {
          ...def,
          async handler(args: Record<string, unknown>, tctx: Parameters<typeof def.handler>[1]) {
            const res = await def.handler(args, tctx);
            if (res.ok !== false && typeof args.path === 'string') {
              guard.noteEdit(args.path);
              editedFiles.add(args.path);
              editSeq += 1;
            }
            return res;
          },
        };
      }
      if (def.name !== 'powershell_execute') return def;
      return {
        ...def,
        async handler(args: Record<string, unknown>, tctx: Parameters<typeof def.handler>[1]) {
          const res = await def.handler(args, tctx);
          const data = res.data as { output?: unknown } | undefined;
          const output = typeof data?.output === 'string' ? data.output : '';
          const guarded = guard.observeShellOutput(output);
          const extra = [guarded.digest, guarded.rollbackNote].filter(Boolean).join('\n\n');
          if (!extra) return res;
          return { ...res, data: { ...(data ?? {}), output: `${output}\n\n${extra}` } };
        },
      };
    });
    const board = new ApprovalBoard();
    const runner = new AgentRunner(kernel, kernel.bus, board);
    let answer = '';
    let status = 'completed';
    let infraError: string | undefined;
    let modelTurns = 0;
    let toolCalls = 0;
    let editSeq = 0;
    let gateSeq = 0;
    let gateRuns = 0;
    let lastGatePassed: boolean | undefined;
    let lastEarlyNudgeTurn = -10;
    let emptyNudges = 0;
    const editedFiles = new Set<string>();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), online.agentTimeoutMs);
    const worktreeDirty = (): boolean =>
      execFileSync('git', ['status', '--porcelain'], { cwd: worktreePath, encoding: 'utf8' }).trim().length > 0;
    const prompt = [
      'You are fixing a real GitHub issue in the checked-out repository at the current working directory.',
      'Rules: modify ONLY source code to fix the issue. Never modify tests, never fetch the upstream patch or search online.',
      'Workflow (fast landing):',
      '1. Locate the target with grep/glob and read only the relevant source region.',
      '2. Make the smallest plausible source edit early, then iterate with the narrow failing test; if repeated edits leave the same failure, the harness rolls back to the last tested checkpoint and you must switch hypothesis.',
      '3. Keep shell/test commands narrow; use the failure digest (expected vs actual) to drive the next edit, and keep the final patch small (only relevant source files).',
      '4. Before finishing, confirm git diff is non-empty and reply concisely. The harness enforces a HARD minimal-test gate (syntax compile + nearest related test file) before your finish is accepted; fix any gate failure instead of only describing it.',
      '',
      `Repository: ${inst.repo}`,
      `Issue:\n${inst.problemStatement}`,
    ].join('\n');
    try {
      const gen = runner.run({
        provider,
        model: online.model,
        messages: [{ role: 'user', content: prompt }],
        tools,
        systemPrompt: 'You are an expert software engineer fixing a real repository issue in an isolated local workspace.',
        sandboxRoot: worktreePath,
        traceId: `swe-${inst.instanceId}-${Date.now()}`,
        maxTurns: online.maxCalls,
        contextWindow: 120000,
        maxTokens: online.maxTokens,
        signal: ac.signal,
        takeMessages: (history: { role?: string; content?: string | null; tool_calls?: unknown[] }[], turn: number) => {
          modelTurns = Math.max(modelTurns, turn + 1);
          const last = history[history.length - 1];
          const finishing = last?.role === 'assistant' && !last.tool_calls?.length && Boolean((last.content ?? '').trim());
          const needDirtyCheck = finishing || (turn >= 5 && turn - lastEarlyNudgeTurn >= 5);
          const dirty = needDirtyCheck ? worktreeDirty() : false;
          if (finishing && dirty) {
            // 最小测试子集硬命令门禁：模型带着已改工作树准备收尾时，runner 实际执行一条窄测试命令。
            if (gateSeq < editSeq && gateRuns < 4) {
              gateSeq = editSeq;
              gateRuns += 1;
              const gate = runMinimalTestGate(worktreePath, [...editedFiles], cfg.env.pythonExe);
              lastGatePassed = gate.passed;
              const header = gate.passed
                ? `[harness 最小测试硬门禁：通过] 已执行：${gate.command}`
                : `[harness 最小测试硬门禁：失败] 已执行：${gate.command}\n不要在此结束；先修复门禁失败（或修正测试暴露的假设），再重新运行并收尾。`;
              return [{ role: 'user', content: `${header}\n${gate.output}` }];
            }
            return [];
          }
          if (finishing && !dirty) {
            if (emptyNudges >= 3) return [];
            emptyNudges += 1;
            return [
              {
                role: 'user',
                content:
                  'No file changes have been saved to the working tree yet (git diff is empty). Do not finish with an empty patch: ' +
                  'edit the source file(s) to implement the fix, run the smallest relevant test, then reply concisely.',
              },
            ];
          }
          if (!finishing && !dirty && turn >= 5 && turn - lastEarlyNudgeTurn >= 5) {
            lastEarlyNudgeTurn = turn;
            return [
              {
                role: 'user',
                content:
                  `You have spent ${turn + 1} turns without saving any edit. Stop exploring and make the smallest plausible source edit NOW ` +
                  '(use write_file/edit_file on the target source), then run only the narrow test needed to check it.',
              },
            ];
          }
          return [];
        },
      } as never);
      for await (const ev of gen as AsyncGenerator<Record<string, unknown>>) {
        if (ev.type === 'delta' && typeof ev.text === 'string') answer += ev.text;
        if (ev.type === 'assistant_done') status = 'completed';
        if (ev.type === 'tool_start') toolCalls += 1;
        if (ev.type === 'approval_required') runner.approveApproval(String(ev.approvalId), true);
        if (ev.type === 'error') {
          const msg = String(ev.error ?? 'unknown');
          status = `error:${msg.slice(0, 120)}`;
          if (isSweInfraError(msg)) {
            infraError = msg.slice(0, 400);
          }
        }
      }
      void answer;
    } catch (err) {
      status = `error: ${(err as Error).message}`;
    } finally {
      clearTimeout(timer);
    }
    execFileSync('git', ['add', '-N', '.'], { cwd: worktreePath, encoding: 'utf8' });
    const patch = execFileSync('git', ['-c', 'core.fileMode=false', 'diff', '--binary'], {
      cwd: worktreePath,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    await kernel.stop();
    kernel = null;
    return {
      patch,
      status,
      tokens: { input: 0, output: 0 },
      modelTurns,
      toolCalls,
      minimalGateRuns: gateRuns,
      ...(lastGatePassed === undefined ? {} : { minimalGatePassed: lastGatePassed }),
      ...(infraError ? { infraError } : {}),
    };
  } finally {
    if (kernel) await kernel.stop().catch(() => undefined);
    if (gw && session) cleanupSessionWorktree(gw, session);
  }
}

export async function runSweBenchmark(cfg: SweRunnerConfig): Promise<{ rows: SweRowResult[]; summary: ReturnType<typeof summarizeSwe> }> {
  if (!existsSync(cfg.dataPath))
    throw new Error(`SWE-bench 数据不存在：${cfg.dataPath}（需从 ModelScope/HuggingFace 预下载 Verified 全量 JSON）`);
  if (!cfg.goldOnly && cfg.online) {
    await (await import('../model-health')).assertModelReadyForOnlineEval({
      baseUrl: cfg.online.baseUrl,
      apiKey: cfg.online.apiKey,
      model: cfg.online.model,
      skip: cfg.skipPreflight,
    });
  }
  const dataset = loadSweDataset(cfg.dataPath);
  const selected = sampleSweStratified(dataset, { size: cfg.size, seed: cfg.seed });
  mkdirSync(cfg.outDir, { recursive: true });
  writeFileSync(join(cfg.outDir, 'sample-manifest.json'), JSON.stringify(selected.map(toSampleEntry), null, 2), 'utf8');
  writeFileSync(join(cfg.outDir, 'public-tasks.json'), JSON.stringify(selected.map(toPublicTask), null, 2), 'utf8');
  const resultsPath = join(cfg.outDir, 'results.json');
  const prev = new Map<string, SweRowResult>();
  if (!cfg.force && existsSync(resultsPath)) {
    try {
      const arr = JSON.parse(readFileSync(resultsPath, 'utf8')) as SweRowResult[];
      for (const r of arr) if (r.outcome !== 'infra_blocked') prev.set(r.instanceId, r);
    } catch {
      /* ignore */
    }
  }
  let targets = selected;
  if (cfg.only) targets = targets.filter((t) => t.instanceId.includes(cfg.only!));
  const todo = targets.filter((t) => !prev.has(t.instanceId));
  console.log(
    `[swe-bench] 抽样 ${selected.length} 题（repo 数 ${new Set(selected.map((s) => s.repo)).size}），已完成缓存 ${prev.size}，待跑 ${todo.length}（goldOnly=${cfg.goldOnly}）`,
  );
  const results = [...prev.values()];
  const goldRefMap = new Map<string, SweGradeResult>();
  if (!cfg.goldOnly && cfg.goldDir) {
    const goldResultsPath = join(cfg.goldDir, 'results.json');
    if (existsSync(goldResultsPath)) {
      const goldArr = JSON.parse(readFileSync(goldResultsPath, 'utf8')) as SweRowResult[];
      for (const r of goldArr) if (r.gold) goldRefMap.set(r.instanceId, r.gold);
    }
  }
  const queue = [...todo];
  const persist = () => {
    const byId = new Map(results.map((r) => [r.instanceId, r]));
    const ordered = selected
      .map((s) => byId.get(s.instanceId))
      .filter((r): r is SweRowResult => Boolean(r))
      .map((r) => (r.gold ? r : { ...r, ...(goldRefMap.has(r.instanceId) ? { gold: goldRefMap.get(r.instanceId)! } : {}) }));
    writeFileSync(resultsPath, JSON.stringify(ordered, null, 2), 'utf8');
    const summary = summarizeSwe(ordered.map((r) => ({ repo: r.repo, outcome: r.outcome, goldOutcome: r.gold?.outcome })));
    writeFileSync(join(cfg.outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  };
  const workers = Array.from({ length: Math.max(1, cfg.concurrency) }, async () => {
    while (queue.length > 0) {
      const inst = queue.shift()!;
      const t0 = Date.now();
      try {
        if (cfg.goldOnly || !cfg.online) {
          const gold = runGoldInFreshWorktree(inst, cfg.env);
          results.push({
            instanceId: inst.instanceId,
            repo: inst.repo,
            difficulty: inst.difficulty,
            outcome: gold.outcome,
            reason: gold.reason,
            durationMs: gold.durationMs,
            gold,
          });
        } else {
          const { patch, status, tokens, infraError, modelTurns, toolCalls, minimalGateRuns, minimalGatePassed } =
            await runAgentInLinkedWorktree(inst, cfg);
          if (infraError && !patch.trim()) {
            results.push({
              instanceId: inst.instanceId,
              repo: inst.repo,
              difficulty: inst.difficulty,
              outcome: 'infra_blocked',
              reason: `模型网关/上游鉴权或网络基础设施错误导致未产出补丁（infra_blocked，不计为 failed）：${infraError}`,
              durationMs: Date.now() - t0,
              modelPatchChars: 0,
              agentStatus: status,
              tokens,
              modelTurns,
              toolCalls,
              minimalGateRuns,
              minimalGatePassed,
            });
          } else {
            const grade = evaluateInLinkedWorktree(inst, patch, cfg.env);
            results.push({
              instanceId: inst.instanceId,
              repo: inst.repo,
              difficulty: inst.difficulty,
              outcome: grade.outcome,
              reason: grade.reason,
              durationMs: Date.now() - t0,
              grade,
              modelPatchChars: patch.length,
              agentStatus: status,
              tokens,
              modelTurns,
              toolCalls,
              minimalGateRuns,
              minimalGatePassed,
            });
          }
        }
      } catch (err) {
        results.push({
          instanceId: inst.instanceId,
          repo: inst.repo,
          difficulty: inst.difficulty,
          outcome: 'infra_blocked',
          reason: `评测异常：${(err as Error).message}`,
          durationMs: Date.now() - t0,
        });
      }
      persist();
      console.log(
        `[swe-bench] [${results.length}/${selected.length}] ${inst.instanceId} -> ${results[results.length - 1]!.outcome} (${((Date.now() - t0) / 1000).toFixed(1)}s)`,
      );
    }
  });
  await Promise.all(workers);
  persist();
  const ordered = JSON.parse(readFileSync(resultsPath, 'utf8')) as SweRowResult[];
  return {
    rows: ordered,
    summary: summarizeSwe(ordered.map((r) => ({ repo: r.repo, outcome: r.outcome, goldOutcome: r.gold?.outcome }))),
  };
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (invokedPath && import.meta.url === invokedPath) {
  runSweBenchmark(buildSweRunnerConfig())
    .then(({ summary }) => {
      console.log(`[swe-bench] DONE ${JSON.stringify(summary)}`);
    })
    .catch((err) => {
      console.error(`[swe-bench] FAILED: ${(err as Error).stack || err}`);
      process.exit(1);
    });
}
