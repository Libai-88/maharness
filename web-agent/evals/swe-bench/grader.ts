import type { SweGradeResult, SweSummary } from './types';

export interface JUnitTestCaseResult {
  classname: string;
  name: string;
  file?: string;
  status: 'passed' | 'failed' | 'error' | 'skipped';
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');
}

/** 从 pytest JUnit XML 文本解析所有 testcase 结果（兼容自闭合与嵌套 failure/error/skipped） */
export function parseJUnitXml(xml: string): JUnitTestCaseResult[] {
  if (!xml.includes('<testcase')) return [];
  const out: JUnitTestCaseResult[] = [];
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attrs = m[1] ?? '';
    const body = m[2] ?? '';
    const attr = (name: string): string | undefined => {
      const am =
        new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`).exec(attrs) ?? new RegExp(`(?:^|\\s)${name}\\s*=\\s*'([^']*)'`).exec(attrs);
      return am ? decodeXmlEntities(am[1]!) : undefined;
    };
    let status: JUnitTestCaseResult['status'] = 'passed';
    if (/<failure\b/.test(body)) status = 'failed';
    else if (/<error\b/.test(body)) status = 'error';
    else if (/<skipped\b/.test(body)) status = 'skipped';
    out.push({ classname: attr('classname') ?? '', name: attr('name') ?? '', file: attr('file'), status });
  }
  return out;
}

/** 判断 JUnit testcase 是否对应 pytest nodeid（兼容参数化 [] 与类方法路径） */
export function junitMatchesNodeId(tc: JUnitTestCaseResult, nodeId: string): boolean {
  const norm = nodeId.trim();
  // 纯测试函数名（无 :: 且不以 .py 结尾，如 sympy 的 test_issue_11617）：严格按测试 name 精确匹配
  if (!norm.includes('::') && !norm.toLowerCase().endsWith('.py')) {
    return tc.name === norm;
  }
  const parts = norm.replace(/\\/g, '/').split('::');
  const filePart = parts[0]!;
  const nameParts = parts.slice(1);
  const leafName = nameParts[nameParts.length - 1] ?? '';
  const dotTail = nameParts.join('.');
  const colTail = nameParts.join('::');
  const nameOk = tc.name === leafName || tc.name === dotTail || tc.name === colTail || dotTail.endsWith(`.${tc.name}`);
  if (!nameOk) return false;
  const fileNoExt = filePart.replace(/\.py$/i, '').replace(/\//g, '.');
  if (tc.file) {
    const tcFile = tc.file.replace(/\\/g, '/');
    if (filePart.endsWith(tcFile) || tcFile.endsWith(filePart)) return true;
  }
  if (!tc.classname) return true;
  const fileBase = fileNoExt.split('.').pop()!;
  return (
    tc.classname === fileNoExt ||
    tc.classname.startsWith(`${fileNoExt}.`) ||
    tc.classname.endsWith(`.${fileBase}`) ||
    fileNoExt.endsWith(`.${tc.classname}`) ||
    tc.classname.endsWith(fileNoExt)
  );
}

export interface ClassifyInput {
  patchApplyOk: boolean;
  patchApplyError?: string;
  exitCode: number | null;
  timedOut: boolean;
  junitXml: string;
  stdout: string;
  stderr: string;
  failToPass: string[];
  passToPass: string[];
  durationMs: number;
}

function tail(s: string, n = 2000): string {
  return s.length > n ? s.slice(-n) : s;
}

/**
 * SWE-bench 标准判定口径（测试运行与环境故障严格分离）：
 * - infra_blocked：patch 应用失败、超时、pytest 未产生任何有效 testcase（依赖缺失/收集崩溃/解释器不可用）。
 * - resolved：全部 FAIL_TO_PASS 与 PASS_TO_PASS 节点均为 passed。
 * - failed：测试确实执行了（有 testcase 记录），但存在目标测试未通过。
 */
export function classifySweRun(input: ClassifyInput): SweGradeResult {
  const cases = parseJUnitXml(input.junitXml);
  const executed = cases.filter((c) => c.status !== 'skipped').length;
  const findStatus = (id: string): string | null => {
    const tc = cases.find((c) => junitMatchesNodeId(c, id));
    return tc ? tc.status : null;
  };
  const f2pOk = input.failToPass.filter((id) => findStatus(id) === 'passed');
  const f2pMiss = input.failToPass.filter((id) => findStatus(id) !== 'passed');
  const p2pOk = input.passToPass.filter((id) => findStatus(id) === 'passed');
  const p2pMiss = input.passToPass.filter((id) => findStatus(id) !== 'passed');
  const base = {
    failToPassPassed: f2pOk,
    failToPassMissing: f2pMiss,
    passToPassPassed: p2pOk,
    passToPassMissing: p2pMiss,
    testsExecuted: executed,
    exitCode: input.exitCode,
    timedOut: input.timedOut,
    durationMs: input.durationMs,
    stdoutTail: tail(input.stdout),
    stderrTail: tail(input.stderr),
  };
  if (!input.patchApplyOk) {
    return { ...base, outcome: 'infra_blocked', reason: `test_patch 应用失败：${input.patchApplyError ?? '未知原因'}` };
  }
  if (input.timedOut) {
    return {
      ...base,
      outcome: 'infra_blocked',
      reason: `测试进程超时终止（部分执行 testcase=${executed}），归为环境/超时类 infra_blocked`,
    };
  }
  if (cases.length === 0) {
    const envHint = /ModuleNotFoundError|ImportError|SyntaxError|INTERNALERROR|No module named|command not found/i.exec(
      input.stderr + input.stdout,
    );
    return {
      ...base,
      outcome: 'infra_blocked',
      reason: `测试未收集到任何 testcase（${envHint ? `环境/收集错误 ${envHint[0]}` : 'pytest 未产出有效 JUnit 用例'}），exitCode=${input.exitCode}`,
    };
  }
  if (f2pMiss.length === 0 && p2pMiss.length === 0) {
    return { ...base, outcome: 'resolved', reason: `全部 FAIL_TO_PASS(${f2pOk.length}) 与 PASS_TO_PASS(${p2pOk.length}) 通过` };
  }
  return {
    ...base,
    outcome: 'failed',
    reason: `测试已执行但目标用例未全过：FAIL_TO_PASS 未过 ${f2pMiss.length}/${input.failToPass.length}，PASS_TO_PASS 未过 ${p2pMiss.length}/${input.passToPass.length}`,
  };
}

export function infraBlockedGrade(reason: string): SweGradeResult {
  return {
    outcome: 'infra_blocked',
    reason,
    failToPassPassed: [],
    failToPassMissing: [],
    passToPassPassed: [],
    passToPassMissing: [],
    testsExecuted: 0,
    exitCode: null,
    timedOut: false,
    durationMs: 0,
    stdoutTail: '',
    stderrTail: '',
  };
}

export function summarizeSwe(rows: Array<{ repo: string; outcome: SweOutcome; goldOutcome?: SweOutcome }>): SweSummary {
  const total = rows.length;
  const resolved = rows.filter((r) => r.outcome === 'resolved').length;
  const failed = rows.filter((r) => r.outcome === 'failed').length;
  const infraBlocked = rows.filter((r) => r.outcome === 'infra_blocked').length;
  const byRepo: SweSummary['byRepo'] = {};
  for (const r of rows) {
    const b = byRepo[r.repo] ?? { total: 0, resolved: 0, infraBlocked: 0 };
    byRepo[r.repo] = b;
    b.total += 1;
    if (r.outcome === 'resolved') b.resolved += 1;
    if (r.outcome === 'infra_blocked') b.infraBlocked += 1;
  }
  const goldSet = rows.filter((r) => r.goldOutcome !== undefined);
  const goldRunnable = goldSet.filter((r) => r.goldOutcome !== 'infra_blocked');
  const summary: SweSummary = {
    total,
    resolved,
    failed,
    infraBlocked,
    resolveRateAll: total > 0 ? resolved / total : 0,
    resolveRateExcludingInfra: total - infraBlocked > 0 ? resolved / (total - infraBlocked) : 0,
    byRepo,
  };
  if (goldSet.length > 0) {
    summary.goldRunnableCount = goldRunnable.length;
    summary.resolveRateOnGoldRunnable =
      goldRunnable.length > 0 ? goldRunnable.filter((r) => r.outcome === 'resolved').length / goldRunnable.length : 0;
  }
  return summary;
}
