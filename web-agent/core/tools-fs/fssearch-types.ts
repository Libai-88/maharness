/** 从原模块外迁的类型与常量声明（纯类型/数据模块，Wave 6.6 复杂度治理）。 */

const DEFAULT_IGNORES = [
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'out',
  'bin',
  'obj',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.gradle',
  'target',
  '.terraform',
];

interface WalkOptions {
  ignore?: string[];
  maxFiles?: number;
  maxMs?: number;
  /** 只收集满足条件的文件（提前过滤，避免全量物化） */
  accept?: (rel: string) => boolean;
}

interface WalkHit {
  abs: string;
  rel: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

interface TreeFingerprint {
  fingerprint: string;
  complete: boolean;
  contentComplete: boolean;
  hits: WalkHit[];
}

interface GrepOptions {
  pattern: string;
  literal?: boolean;
  ignoreCase?: boolean;
  /** 限定检索范围（沙箱相对目录），默认 '.' */
  path?: string;
  glob?: string;
  maxFileBytes?: number;
  contextLines?: number;
  accept?: (relativePath: string) => boolean;
}

interface GrepMatch {
  file: string;
  line: number;
  text: string;
  before?: string[];
  after?: string[];
}

interface GrepResult {
  matches: GrepMatch[];
  files: string[];
  totalFiles: number;
  scannedFiles: number;
  truncated: boolean;
  error?: string;
}

interface EditOp {
  oldText: string;
  newText: string;
  replaceAll?: boolean;
}

type EditOutcome =
  | { ok: true; text: string; applied: { index: number; replaced: number }[] }
  | { ok: false; error: string; failedIndex: number };

export type { WalkOptions, WalkHit, TreeFingerprint, GrepOptions, GrepMatch, GrepResult, EditOp, EditOutcome };
export { DEFAULT_IGNORES };
