/**
 * 技能 SKILL.md frontmatter 极简零依赖解析：仅覆盖风险扫描需要的顶层标量、行内数组、列表与单层映射。
 * 刻意不引入 kernel 或 YAML 运行时依赖，保持 core 文件零 SDK 依赖面增量。
 */

function stripQuote(raw: string): string {
  return raw
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim();
}

function parseValue(raw: string): unknown {
  const t = raw.trim();
  if (t.startsWith('[') && t.endsWith(']'))
    return t
      .slice(1, -1)
      .split(',')
      .map((item) => stripQuote(item))
      .filter(Boolean);
  return stripQuote(t);
}

function consumeIndented(lines: string[], start: number, key: string, out: Record<string, unknown>): number {
  let list: string[] | null = [];
  let map: Record<string, unknown> | null = null;
  let i = start;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) break;
    const item = /^\s*-\s+(.+)$/.exec(line);
    const sub = /^\s+([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (item && list) list.push(stripQuote(item[1]));
    else if (sub) {
      list = null;
      map ??= {};
      map[sub[1]] = parseValue(sub[2]);
    }
  }
  out[key] = list ? list : (map ?? []);
  return i;
}

/** 解析 SKILL.md 头部 YAML frontmatter 子集（顶层字段 + 缩进列表/映射）。 */
export function parseSkillManifest(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return out;
  const lines = m[1].split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    i++;
    if (!line.trim() || line.trimStart().startsWith('#') || /^\s/.test(line)) continue;
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, rest] = kv;
    if (rest.trim()) out[key] = parseValue(rest);
    else i = consumeIndented(lines, i, key, out) - 1;
    if (i === lines.length) break;
  }
  return out;
}

/** 读取字段为字符串数组（数组原样返回；逗号/换行分隔字符串拆分；其余返回空数组）。 */
export function manifestList(data: Record<string, unknown>, key: string): string[] {
  const v = data[key];
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string')
    return v
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  return [];
}
