/** 从审查者输出中稳健抽取 JSON（容忍代码围栏/前后废话）；抽取失败时降级为 concern */
export function parseReview(text: string): {
  verdict: 'pass' | 'concern' | 'fail';
  summary: string;
  issues: { severity: 'critical' | 'major' | 'minor'; point: string; evidence?: string }[];
  confidence: number;
  parsed: boolean;
} {
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const obj = JSON.parse(text.slice(start, end + 1)) as {
        verdict?: unknown;
        summary?: unknown;
        issues?: unknown;
        confidence?: unknown;
      };
      const verdict = obj.verdict === 'pass' || obj.verdict === 'fail' ? obj.verdict : 'concern';
      const issues = Array.isArray(obj.issues)
        ? obj.issues.filter(
            (i): i is { severity: 'critical' | 'major' | 'minor'; point: string; evidence?: string } =>
              !!i && typeof i === 'object' && typeof (i as { point?: unknown }).point === 'string',
          )
        : [];
      const parsed =
        (obj.verdict === 'pass' || obj.verdict === 'concern' || obj.verdict === 'fail') &&
        typeof obj.summary === 'string' &&
        Array.isArray(obj.issues) &&
        typeof obj.confidence === 'number';
      return {
        verdict,
        summary: typeof obj.summary === 'string' ? obj.summary : '',
        issues,
        confidence: typeof obj.confidence === 'number' ? Math.max(0, Math.min(1, obj.confidence)) : 0.5,
        parsed,
      };
    }
  } catch {
    /* 落入降级 */
  }
  return {
    verdict: 'concern',
    summary: '审查输出无法解析为结构化 JSON，请人工查看原文',
    issues: [{ severity: 'major', point: '非结构化输出', evidence: text.slice(0, 500) }],
    confidence: 0,
    parsed: false,
  };
}
