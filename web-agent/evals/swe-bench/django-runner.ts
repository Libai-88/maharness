import type { SweGradeResult } from './types';

/**
 * SWE-bench 中 Django / unittest 格式标签形如：
 *   `test_union_with_values (queries.test_qs_combinators.QuerySetSetOperationTests)`
 * 部分原始标签在右括号后还附带测试 docstring 描述文本，规范化时统一截断为标准 `method (mod.Class)`。
 */
const LABEL_HEAD_RE = /^\s*(\S+)\s+\(([\w.]+)\)/;

export function normalizeDjangoLabel(id: string): string {
  const m = LABEL_HEAD_RE.exec(id);
  return m ? `${m[1]} (${m[2]})` : id.trim();
}

/**
 * 清洗 SWE-bench 原始 FAIL_TO_PASS / PASS_TO_PASS 中混入的 docstring 文本碎片。
 * 上游构造列表时按行切分 unittest 输出，偶尔把测试 docstring 英文句子误收进数组。
 * 合法 unittest 标签只有 `method (mod.Class)` 或无空格的 `dotted.module.path` 两种形态；
 * 含空格却不带 `(Class)` 括号的自然语言句子一律视为 docstring 碎片剔除（与官方解析行为一致）。
 */
export function sanitizeDjangoLabels(ids: string[]): string[] {
  return ids.map((s) => String(s).trim()).filter((s) => LABEL_HEAD_RE.test(s) || (!s.includes(' ') && s.includes('.')));
}

export function isUnittestStyleLabels(testIds: string[]): boolean {
  if (!testIds.length) return false;
  return testIds.every((id) => LABEL_HEAD_RE.test(id) || (!id.includes('::') && !id.endsWith('.py') && id.split('.').length >= 4));
}

/** `'method (mod.Class)'` -> `'mod.Class.method'`（若已是点分标签则原样返回） */
export function toDottedTestLabel(id: string): string {
  const m = LABEL_HEAD_RE.exec(id);
  return m ? `${m[2]}.${m[1]}` : id.trim();
}

function statusOf(text: string): 'passed' | 'failed' | 'error' | 'skipped' | null {
  const t = text.trim().toLowerCase();
  if (t.startsWith('ok') || t.startsWith('expected failure')) return 'passed';
  if (t.startsWith('fail')) return 'failed';
  if (t.startsWith('error')) return 'error';
  if (t.startsWith('skipped') || t.startsWith('skip')) return 'skipped';
  return null;
}

/**
 * 解析 unittest / Django runtests.py --verbosity 2 输出，同时兼容两种真实格式：
 * 1) 单行式：`test_x (mod.Cls.test_x) ... ok`
 * 2) 带 docstring 两行式：
 *    `test_x (mod.Cls.test_x)`
 *    `Docstring 首行 ... ok`
 */
export function parseUnittestVerboseToIds(output: string, wantedIds: string[]): Map<string, 'passed' | 'failed' | 'error' | 'skipped'> {
  const result = new Map<string, 'passed' | 'failed' | 'error' | 'skipped'>();
  const entries = wantedIds.map((raw) => {
    const id = normalizeDjangoLabel(raw);
    const m = LABEL_HEAD_RE.exec(id);
    return {
      id,
      dotted: toDottedTestLabel(id),
      method: m ? m[1]! : id.split('.').pop()!,
      modClass: m ? m[2]! : '',
    };
  });
  const lines = output.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    let method = '';
    let classPathInParen = '';
    let st: 'passed' | 'failed' | 'error' | 'skipped' | null = null;
    const single = /^(\S+)\s+\(([\w.]+)\)\s+\.\.\.\s*(.*)$/.exec(line);
    if (single) {
      method = single[1]!;
      classPathInParen = single[2]!;
      st = statusOf(single[3] || '');
    } else {
      const headOnly = /^(\S+)\s+\(([\w.]+)\)\s*$/.exec(line);
      if (!headOnly) continue;
      method = headOnly[1]!;
      classPathInParen = headOnly[2]!;
      // 向后最多看 4 行寻找 `... ok` 或独立状态行（docstring 可能跨多行或被 warning 打断）
      for (let j = i + 1; j < Math.min(lines.length, i + 5); j += 1) {
        const nl = lines[j]!.trim();
        const dotsIdx = nl.lastIndexOf('...');
        const candidate = statusOf(dotsIdx >= 0 ? nl.slice(dotsIdx + 3) : nl);
        if (candidate) {
          st = candidate;
          i = j;
          break;
        }
        if (/^test_\S+\s+\(/.test(nl)) break;
      }
      if (!st) continue;
    }
    if (!st) continue;
    for (const e of entries) {
      const parenMatch = e.modClass ? classPathInParen === e.modClass || classPathInParen === e.dotted : false;
      if (e.modClass && method === e.method && parenMatch) {
        result.set(e.id, st);
      } else if (
        !e.modClass &&
        (method === e.method || `${classPathInParen}.${method}` === e.dotted || classPathInParen.endsWith(e.dotted))
      ) {
        result.set(e.id, st);
      }
    }
  }
  return result;
}

export function classifyUnittestResult(
  rawMap: Map<string, 'passed' | 'failed' | 'error' | 'skipped'>,
  failToPassRaw: string[],
  passToPassRaw: string[],
  base: {
    exitCode: number | null;
    timedOut: boolean;
    durationMs: number;
    stdout: string;
    stderr: string;
    patchApplyOk: boolean;
    patchApplyError?: string;
  },
): SweGradeResult {
  // 统一按规范化标签索引，避免原始标签附带 docstring 描述时查不到
  const map = new Map<string, 'passed' | 'failed' | 'error' | 'skipped'>();
  for (const [k, v] of rawMap.entries()) map.set(normalizeDjangoLabel(k), v);
  const failToPass = failToPassRaw.map(normalizeDjangoLabel);
  const passToPass = passToPassRaw.map(normalizeDjangoLabel);
  const combinedOut = base.stdout + '\n' + base.stderr;
  const f2pOk = failToPass.filter((id) => map.get(id) === 'passed');
  const f2pMiss = failToPass.filter((id) => map.get(id) !== 'passed');
  const p2pOk = passToPass.filter((id) => map.get(id) === 'passed');
  const p2pMiss = passToPass.filter((id) => map.get(id) !== 'passed');
  const common = {
    failToPassPassed: f2pOk,
    failToPassMissing: f2pMiss,
    passToPassPassed: p2pOk,
    passToPassMissing: p2pMiss,
    testsExecuted: map.size,
    exitCode: base.exitCode,
    timedOut: base.timedOut,
    durationMs: base.durationMs,
    stdoutTail: base.stdout.slice(-2000),
    stderrTail: base.stderr.slice(-2000),
  };
  if (!base.patchApplyOk) return { ...common, outcome: 'infra_blocked', reason: `test_patch 应用失败：${base.patchApplyError ?? ''}` };
  if (base.timedOut) return { ...common, outcome: 'infra_blocked', reason: '测试进程超时终止，归为 infra_blocked' };
  if (map.size === 0) {
    return {
      ...common,
      outcome: 'infra_blocked',
      reason: 'runtests/unittest 未执行到任何目标测试（可能环境依赖缺失或标签未匹配），归为 infra_blocked',
    };
  }
  const envImportErr = /ModuleNotFoundError|ImportError/.test(combinedOut);
  const allTargets = [...failToPass, ...passToPass];
  const unseen = allTargets.filter((id) => !map.has(id));
  if (envImportErr && unseen.length > 0) {
    return {
      ...common,
      outcome: 'infra_blocked',
      reason: `部分目标测试因环境导入错误（ModuleNotFoundError/ImportError）未执行到（未执行 ${unseen.length}/${allTargets.length}），归为 infra_blocked`,
    };
  }
  if (f2pMiss.length === 0 && p2pMiss.length === 0) {
    return { ...common, outcome: 'resolved', reason: `全部 FAIL_TO_PASS(${f2pOk.length}) 与 PASS_TO_PASS(${p2pOk.length}) 通过` };
  }
  return {
    ...common,
    outcome: 'failed',
    reason: `测试已执行但目标用例未全过：FAIL_TO_PASS 未过 ${f2pMiss.length}/${failToPass.length}，PASS_TO_PASS 未过 ${p2pMiss.length}/${passToPass.length}`,
  };
}
