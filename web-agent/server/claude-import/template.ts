/**
 * server/claude-import/template.ts —— Claude Code 斜杠命令参数占位符展开与名称清洗
 * 支持 $ARGUMENTS / $1..$9 位置参数；无占位符时参数附加到模板末尾（与 Claude Code 语义一致）。
 */

/** 转为安全本地标识（小写字母/数字/中划线/下划线），绝不包含路径分隔符或 .. */
export function safeImportSlug(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

/** 校验斜杠命令名（不含前导 /），防覆盖内置命令由调用方另行判断。 */
export const BUILTIN_COMMAND_NAMES = new Set(['help', 'new', 'clear', 'plan', 'goal', 'normal', 'model']);

export function isValidCommandName(name: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name);
}

function splitArgs(raw: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m = re.exec(raw);
  while (m !== null) {
    out.push(m[1] ?? m[2] ?? m[3] ?? '');
    m = re.exec(raw);
  }
  return out;
}

/** 展开 Claude Code 命令模板中的 $ARGUMENTS 与 $1..$9。 */
export function renderArgumentTemplate(template: string, rawArgs: string): string {
  const trimmed = rawArgs.trim();
  const positional = splitArgs(trimmed);
  let hasPlaceholder = false;
  let out = template.replace(/\$ARGUMENTS\b/g, () => {
    hasPlaceholder = true;
    return trimmed;
  });
  out = out.replace(/\$([1-9])\b/g, (_full, idx: string) => {
    hasPlaceholder = true;
    return positional[Number(idx) - 1] ?? '';
  });
  if (!hasPlaceholder && trimmed) return `${out.trimEnd()}\n\n${trimmed}`;
  return out;
}

/** Claude Code 内置工具名到 maharness 常见工具名的参考映射（仅供预览展示，原样保留原名供权限核对）。 */
export const CLAUDE_TOOL_HINTS: Record<string, string> = {
  Read: '文件读取类工具（read_document_content / 文件工具）',
  Write: '文件写入类工具（file_write / 文档工具）',
  Edit: '文件编辑类工具（文档编辑 / patch 工具）',
  Bash: '命令执行类工具（powershell / 沙箱命令工具）',
  Grep: '内容检索类工具（ripgrep / search）',
  Glob: '文件匹配类工具（文件检索）',
};
