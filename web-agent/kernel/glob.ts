/**
 * kernel/glob.ts —— 跨插件共用的 glob 匹配（纯函数，零 I/O）。
 *
 * 单独留在内核的原因：规则引擎（kernel/rules.ts）在工具审批前要用它匹配
 * tool / path，而文件检索工具也需要同一套 glob 语义。它不含业务状态，
 * 属于 ADR 0006 第 2 类「跨插件机制」；文件遍历与编辑实现则跟着 tools-fs 走。
 */

/** glob → RegExp：支持 ** / * / ? / {a,b}；不含 / 的模式同时按 basename 匹配 */
export function globToRegex(pattern: string): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          i += 2;
          re += '(?:.*/)?';
        } else {
          i += 1;
          re += '.*';
        }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = pattern.indexOf('}', i);
      if (end > i) {
        re += `(?:${pattern
          .slice(i + 1, end)
          .split(',')
          .map(escapeRe)
          .join('|')})`;
        i = end;
      } else re += '\\{';
    } else if (c === '.') re += '\\.';
    else if (c === '/') re += '/';
    else re += escapeRe(c);
  }
  return new RegExp(`^${re}$`);
}

function escapeRe(s: string): string {
  return s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

/** 路径是否命中 glob（无斜杠模式退化为 basename 匹配） */
export function matchesGlob(rel: string, pattern: string): boolean {
  const p = pattern.replace(/\\/g, '/');
  const re = globToRegex(p);
  if (re.test(rel)) return true;
  if (!p.includes('/')) {
    const base = rel.slice(rel.lastIndexOf('/') + 1);
    return re.test(base);
  }
  return false;
}
