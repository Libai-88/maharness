import type { SandboxDeniedInfo } from './types';

const DENY_PATTERNS = [
  /\b(EPERM|EACCES|EBUSY)\b/i,
  /operation not permitted/i,
  /permission denied/i,
  /access (?:is )?denied/i,
  /0x80070005/i,
  /拒绝访问/,
];

export function isAccessDeniedText(text: string): boolean {
  return DENY_PATTERNS.some((re) => re.test(text));
}

/** 从子进程 stderr/stdout 中尽力提取被拒写的具体路径（用于最小范围提权申请）。 */
export function extractDeniedPath(text: string): string | undefined {
  // Node fs 报错格式：open 'D:\foo\bar.txt' / mkdir '...'
  const m = /(?:open|mkdir|unlink|rmdir|rename|stat|access|write)\s+'([^'\r\n]+)'/i.exec(text);
  if (m?.[1]) return m[1];
  const winPath = /([A-Za-z]:\\[^\s"'<>|]+)/.exec(text);
  if (winPath?.[1]) return winPath[1].replace(/[.,)]+$/, '');
  const uncPath = /(\\\\\?\\[^\s"'<>|]+|\\\\[^\s"'<>|]+)/.exec(text);
  return uncPath?.[1];
}

export function classifyPathDenial(text: string): SandboxDeniedInfo | null {
  if (!isAccessDeniedText(text)) return null;
  const value = extractDeniedPath(text) ?? '(unknown-path)';
  return {
    code: 'SANDBOX_DENIED',
    deniedResource: { kind: 'path', value, operation: 'write' },
    hint: `低完整性沙箱阻止了对 ${value} 的写入。可发起最小范围提权申请，仅对本会话放宽该精确路径。`,
  };
}
