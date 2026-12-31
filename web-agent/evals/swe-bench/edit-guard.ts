/**
 * evals/swe-bench/edit-guard.ts —— 编辑检查点守卫（Slice 3）。
 *
 * 目标：同一批失败测试连续多次编辑仍无改善，或短时间产生超大脏补丁时，
 * 自动把工作树回滚到最近一次「已测试且严格更优」的补丁检查点，并把回滚事实回喂模型，
 * 阻止模型在错误思路上继续堆叠编辑（对应 SWE-bench 中空补丁/超大补丁超时失败）。
 *
 * 安全约束：没有可证明更优的非空检查点时绝不回滚到空基线（否则会反复清空模型已有进展）；
 * 此时只给「换假设」提示。仅服务评测 runner 的隔离 worktree，不改产品运行时行为。
 */
import { execFileSync } from 'node:child_process';
import { relative, resolve } from 'node:path';
import { scanTestFailures, type TestFailureScan } from './test-feedback';

export const DEFAULT_MAX_STAGNANT_TESTS = 3;
export const DEFAULT_MAX_PATCH_BYTES = 200_000;

export interface EditGuardOptions {
  worktreePath: string;
  maxStagnantTests?: number;
  maxPatchBytes?: number;
}

export interface EditGuardObservation {
  digest: string | null;
  rollbackNote: string | null;
}

type GitOpts = { cwd: string; encoding: 'utf8'; input?: string; maxBuffer?: number };

function git(args: string[], opts: GitOpts): string {
  return execFileSync('git', args, opts);
}

function capturePatch(cwd: string): string {
  git(['add', '-N', '.'], { cwd, encoding: 'utf8' });
  return git(['-c', 'core.fileMode=false', 'diff', '--binary'], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function restorePatch(cwd: string, patch: string): void {
  git(['reset', '--hard', 'HEAD'], { cwd, encoding: 'utf8' });
  git(['clean', '-fd'], { cwd, encoding: 'utf8' });
  if (patch.trim()) {
    git(['apply', '--binary', '--whitespace=nowarn', '-'], { cwd, encoding: 'utf8', input: patch, maxBuffer: 32 * 1024 * 1024 });
  }
}

function failureSignature(failures: string[]): string[] {
  return failures.length ? failures : ['<assertion-failure>'];
}

function strictlyImproved(current: string[], previous: string[]): boolean {
  if (!previous.length) return false;
  const prev = new Set(previous);
  const cur = new Set(current);
  if (cur.size >= prev.size) return false;
  return [...cur].every((name) => prev.has(name));
}

function dominantEditedFile(edits: Map<string, number>): string {
  let best = '';
  let bestCount = 0;
  for (const [file, count] of edits) {
    if (count > bestCount) {
      best = file;
      bestCount = count;
    }
  }
  return best ? `${best}（本次迭代编辑 ${bestCount} 次）` : '未记录到文件路径';
}

export class PatchCheckpointGuard {
  private readonly cwd: string;
  private readonly maxStagnantTests: number;
  private readonly maxPatchBytes: number;
  private baselineFailures: string[] | null = null;
  private checkpointPatch = '';
  private checkpointFailures: string[] | null = null;
  private stagnantRuns = 0;
  private editsSinceTest = new Map<string, number>();

  constructor(opts: EditGuardOptions) {
    this.cwd = opts.worktreePath;
    this.maxStagnantTests = Math.max(1, opts.maxStagnantTests ?? DEFAULT_MAX_STAGNANT_TESTS);
    this.maxPatchBytes = Math.max(1024, opts.maxPatchBytes ?? DEFAULT_MAX_PATCH_BYTES);
  }

  noteEdit(path: string | undefined): void {
    if (!path) return;
    const rel = relative(this.cwd, resolve(this.cwd, path)).replaceAll('\\', '/') || '.';
    this.editsSinceTest.set(rel, (this.editsSinceTest.get(rel) ?? 0) + 1);
  }

  observeShellOutput(output: string): EditGuardObservation {
    const scan = this.scan(output);
    if (!scan.digest) return { digest: null, rollbackNote: null };
    try {
      return this.observeFailure(scan);
    } catch {
      // 守卫失败不能影响主评测流程；保持原输出回喂，继续跑题。
      return { digest: scan.digest, rollbackNote: null };
    }
  }

  private scan(output: string): TestFailureScan {
    return scanTestFailures(output);
  }

  private observeFailure(scan: TestFailureScan): EditGuardObservation {
    const patch = capturePatch(this.cwd);
    const patchBytes = Buffer.byteLength(patch, 'utf8');
    const failures = failureSignature(scan.failures);
    if (patchBytes > this.maxPatchBytes) return this.rollback(scan, 'patch-too-large');
    if (this.checkpointFailures === null) return this.bootstrap(scan, patch, failures);
    if (strictlyImproved(failures, this.checkpointFailures)) return this.acceptImprovement(scan, patch, failures);
    return this.onStagnation(scan, failures);
  }

  /** 尚无更优检查点：先记录基线失败集合，只有当失败集合严格缩小才建立检查点。 */
  private bootstrap(scan: TestFailureScan, patch: string, failures: string[]): EditGuardObservation {
    const isBaseline = patch.trim() === '' && this.baselineFailures === null;
    if (isBaseline) {
      this.baselineFailures = failures;
      this.resetCounters();
      return { digest: scan.digest, rollbackNote: null };
    }
    if (this.baselineFailures !== null) {
      if (!strictlyImproved(failures, this.baselineFailures)) return this.onStagnation(scan, failures);
      return this.acceptImprovement(scan, patch, failures);
    }
    // 未观测过干净基线且已有非空补丁：把这次已测状态当作初始检查点（非空，不会清空进展）。
    this.checkpointPatch = patch;
    this.checkpointFailures = failures;
    this.resetCounters();
    return { digest: scan.digest, rollbackNote: null };
  }

  private acceptImprovement(scan: TestFailureScan, patch: string, failures: string[]): EditGuardObservation {
    this.checkpointPatch = patch;
    this.checkpointFailures = failures;
    this.resetCounters();
    return { digest: scan.digest, rollbackNote: null };
  }

  private onStagnation(scan: TestFailureScan, failures: string[]): EditGuardObservation {
    if (this.editsSinceTest.size === 0) return { digest: scan.digest, rollbackNote: null };
    this.stagnantRuns += 1;
    if (this.stagnantRuns < this.maxStagnantTests) return { digest: scan.digest, rollbackNote: null };
    if (this.checkpointFailures === null) return this.stagnationNudge(scan, failures);
    return this.rollback(scan, 'stagnant');
  }

  private stagnationNudge(scan: TestFailureScan, failures: string[]): EditGuardObservation {
    const edited = dominantEditedFile(this.editsSinceTest);
    this.resetCounters();
    return {
      digest: scan.digest,
      rollbackNote:
        `[harness 编辑守卫] 连续 ${this.maxStagnantTests} 次测试未改善（失败用例数仍为 ${failures.length}），` +
        `最近编辑集中在 ${edited}；还没有可证明更优的补丁检查点可回滚，因此保留当前工作树。` +
        '请换一个修复假设，只改最小范围并运行最窄测试，避免继续堆叠同思路修改。',
    };
  }

  private rollback(scan: TestFailureScan, reason: 'patch-too-large' | 'stagnant'): EditGuardObservation {
    const edited = dominantEditedFile(this.editsSinceTest);
    const targetPatch = Buffer.byteLength(this.checkpointPatch, 'utf8') > this.maxPatchBytes ? '' : this.checkpointPatch;
    restorePatch(this.cwd, targetPatch);
    this.checkpointPatch = targetPatch;
    const why =
      reason === 'patch-too-large'
        ? `工作树补丁超过 ${this.maxPatchBytes} 字节预算`
        : `连续 ${this.stagnantRuns} 次测试未改善（失败用例数仍为 ${scan.failures.length || 1}）`;
    this.resetCounters();
    const targetLabel = targetPatch.trim() ? '最近一次更优的测试检查点' : '干净基线（清空超预算改动）';
    return {
      digest: scan.digest,
      rollbackNote:
        `[harness 编辑守卫] ${why}，最近编辑集中在 ${edited}；已把工作树回滚到${targetLabel}。` +
        '请不要重复同一组修改，基于上面的失败摘要换一个修复假设，再只改最小范围并运行最窄测试。',
    };
  }

  private resetCounters(): void {
    this.stagnantRuns = 0;
    this.editsSinceTest.clear();
  }
}
