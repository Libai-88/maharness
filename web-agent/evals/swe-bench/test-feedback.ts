/**
 * evals/swe-bench/test-feedback.ts —— 测试失败输出摘要（期望 vs 实际对比回喂）。
 *
 * 只做确定性文本归约：从 pytest / unittest 风格输出中抽取失败测试名与断言差异行，
 * 附在 shell 工具结果末尾（有字符预算上限），不改变原始输出、不做任何模型推断。
 */

export const TEST_FEEDBACK_MAX_CHARS = 1200;

const FAILURE_SIGNAL =
  /(?:^|\n)\s*(?:FAILED\b|FAIL:|ERROR\b|={2,}\s*FAILURES|AssertionError\b|E\s+(?:assert|\w+Error)|[1-9]\d*\s+failed\b|FAILED \()/m;

const MAX_FAILED_LINES = 8;
const MAX_ASSERT_LINES = 14;

export interface TestFailureScan {
  /** 去重后的失败用例标识（FAILED/FAIL/ERROR 行标准化后）；无显式用例名时为空。 */
  failures: string[];
  /** 供模型阅读的紧凑摘要；无失败信号为 null。 */
  digest: string | null;
}

function normalizeFailureName(trimmed: string): string {
  if (trimmed.startsWith('FAILED ')) {
    const [name = ''] = trimmed.slice(7).split(' - ');
    return name.trim().slice(0, 200);
  }
  if (trimmed.startsWith('FAIL:')) {
    return trimmed
      .slice(5)
      .replace(/\s*\([^)]*\)\s*$/, '')
      .trim()
      .slice(0, 200);
  }
  if (trimmed.startsWith('ERROR')) return trimmed.slice(0, 200);
  return trimmed.slice(0, 200);
}

/** 扫描失败信号并返回结构化失败用例列表 + 模型可读摘要。 */
export function scanTestFailures(output: string): TestFailureScan {
  if (!output || output.length < 20 || !FAILURE_SIGNAL.test(output)) return { failures: [], digest: null };
  const lines = output.split(/\r?\n/).map((line) => line.replace(/\s+$/, ''));
  const failedLines: string[] = [];
  const failures: string[] = [];
  const assertions: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if ((/^(?:FAILED|ERROR)\b/.test(trimmed) || /^FAIL:\s/.test(trimmed)) && !failedLines.includes(trimmed)) {
      failedLines.push(trimmed.slice(0, 240));
      const name = normalizeFailureName(trimmed);
      if (name && !failures.includes(name)) failures.push(name);
      continue;
    }
    if (/^E\s+\S/.test(trimmed) || /^AssertionError\b/.test(trimmed) || /^>\s+assert\b/.test(trimmed)) {
      const compact = trimmed.slice(0, 240);
      if (!assertions.includes(compact)) assertions.push(compact);
    }
  }
  const parts: string[] = [];
  if (failedLines.length) {
    parts.push(`失败用例（${failedLines.length}）：\n${failedLines.slice(0, MAX_FAILED_LINES).join('\n')}`);
  }
  if (assertions.length) {
    parts.push(`期望 vs 实际（断言片段）：\n${assertions.slice(0, MAX_ASSERT_LINES).join('\n')}`);
  }
  if (!parts.length) return { failures, digest: null };
  const digest = `测试失败摘要（确定性抽取，供定位修复）：\n${parts.join('\n')}`;
  return {
    failures,
    digest: digest.length > TEST_FEEDBACK_MAX_CHARS ? `${digest.slice(0, TEST_FEEDBACK_MAX_CHARS - 1)}…` : digest,
  };
}

/** 从测试输出中提取紧凑的失败摘要；无失败信号返回 null。 */
export function buildTestFailureDigest(output: string): string | null {
  return scanTestFailures(output).digest;
}
