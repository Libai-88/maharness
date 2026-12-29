/**
 * core/document/validate-rules.ts —— 纯函数体检规则：占位符、标题跳级、必需章节与参考文献编号连续性。
 *
 * 不依赖 IO 与 kernel；同时供文本同步体检（batch-validate）和 worker 内 Office 深度体检复用。
 */
export interface ValidationIssue {
  code: string;
  message: string;
  blockId?: string;
}

export interface DeepValidateOptions {
  requiredSections?: string[];
  placeholderPatterns?: string[];
  checkPlaceholders?: boolean;
  checkReferences?: boolean;
}

export interface TextSection {
  id?: string;
  text: string;
  level?: number;
}

const DEFAULT_PLACEHOLDERS = [
  '\\{\\{[^{}\\n]{1,80}\\}\\}',
  '\\$\\{[^{}\\n]{1,60}\\}',
  '【[^】\\n]{0,16}(?:待填|待补|占位|请填写)[^】\\n]{0,16}】',
  '\\b(?:TBD|TODO)\\b',
  '待补充|待填写',
];

const MAX_SCAN_CHARS = 2_000_000;
const MAX_PLACEHOLDER_HITS = 12;

export function normalizeValidateOptions(raw: unknown): DeepValidateOptions {
  if (!raw || typeof raw !== 'object') return {};
  const input = raw as Record<string, unknown>;
  const result: DeepValidateOptions = {};
  if (Array.isArray(input.requiredSections)) {
    result.requiredSections = input.requiredSections
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => item.slice(0, 80))
      .slice(0, 50);
  }
  if (Array.isArray(input.placeholderPatterns)) {
    const patterns = input.placeholderPatterns.filter((item): item is string => typeof item === 'string').slice(0, 10);
    for (const pattern of patterns) {
      if (!pattern || pattern.length > 80) throw new Error('自定义占位符表达式需为 1–80 字符');
      new RegExp(pattern); // 提前校验正则合法性，非法表达式直接给出参数错误
    }
    result.placeholderPatterns = patterns;
  }
  if (input.checkPlaceholders === false) result.checkPlaceholders = false;
  if (input.checkReferences === true) result.checkReferences = true;
  return result;
}

function placeholderRegexes(options: DeepValidateOptions): RegExp[] {
  const sources = options.placeholderPatterns?.length ? [...DEFAULT_PLACEHOLDERS, ...options.placeholderPatterns] : DEFAULT_PLACEHOLDERS;
  return sources.map((pattern) => new RegExp(pattern, 'gm'));
}

function placeholderIssues(sections: TextSection[], options: DeepValidateOptions): ValidationIssue[] {
  if (options.checkPlaceholders === false) return [];
  const regexes = placeholderRegexes(options);
  const issues: ValidationIssue[] = [];
  for (const section of sections) {
    const text = section.text.slice(0, MAX_SCAN_CHARS);
    for (const re of regexes) {
      re.lastIndex = 0;
      let hit = re.exec(text);
      while (hit && issues.length < MAX_PLACEHOLDER_HITS) {
        const sample = hit[0].replace(/\s+/g, ' ').slice(0, 40);
        issues.push({ code: 'PLACEHOLDER_LEFT', message: `疑似残留占位符“${sample}”`, ...(section.id ? { blockId: section.id } : {}) });
        hit = re.exec(text);
      }
      if (issues.length >= MAX_PLACEHOLDER_HITS) return issues;
    }
  }
  return issues;
}

function headingSkipIssues(headings: TextSection[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  let previous = 0;
  for (const heading of headings) {
    const level = heading.level ?? 1;
    if (previous > 0 && level > previous + 1)
      issues.push({
        code: 'HEADING_LEVEL_SKIP',
        message: `标题层级从 H${previous} 直接跳到 H${level}：“${heading.text.slice(0, 30)}”`,
        ...(heading.id ? { blockId: heading.id } : {}),
      });
    previous = level;
  }
  return issues;
}

function missingSectionIssues(headings: TextSection[], required?: string[]): ValidationIssue[] {
  if (!required?.length) return [];
  const normalize = (value: string) => value.replace(/\s+/g, '').toLowerCase();
  const haystacks = headings.map((heading) => normalize(heading.text));
  return required
    .filter((title) => !haystacks.some((text) => text.includes(normalize(title))))
    .map((title) => ({ code: 'REQUIRED_SECTION_MISSING', message: `缺少必需章节标题：“${title}”` }));
}

export function referenceWarnings(text: string): ValidationIssue[] {
  const anchor = /^(?:#{1,6}\s*)?(?:参考文献|References)\s*$/im.exec(text);
  if (!anchor) return [];
  const tail = text.slice(anchor.index + anchor[0].length, anchor.index + anchor[0].length + MAX_SCAN_CHARS);
  const numbers = [...tail.matchAll(/^\s*\[(\d+)\]\s*\S/gm)].map((match) => Number(match[1]));
  if (numbers.length < 2 || Math.max(...numbers) > 2_000) return [];
  const present = new Set(numbers);
  const max = Math.max(...numbers);
  const missing: number[] = [];
  for (let n = 1; n <= max && missing.length < 10; n++) if (!present.has(n)) missing.push(n);
  const duplicates = [...new Set(numbers.filter((n, index) => numbers.indexOf(n) !== index))].slice(0, 5);
  const warnings: ValidationIssue[] = [];
  if (missing.length)
    warnings.push({
      code: 'REFERENCE_NUMBER_GAP',
      message: `参考文献编号不连续，缺号：${missing.join(', ')}${max > 0 && missing.length === 10 ? ' …' : ''}`,
    });
  if (duplicates.length) warnings.push({ code: 'REFERENCE_DUPLICATE_NUMBER', message: `参考文献编号重复：${duplicates.join(', ')}` });
  return warnings;
}

export function sectionsStructureChecks(
  sections: TextSection[],
  headings: TextSection[],
  options: DeepValidateOptions,
  withReferences: boolean,
): { issues: ValidationIssue[]; warnings: ValidationIssue[] } {
  const issues = [
    ...placeholderIssues(sections, options),
    ...headingSkipIssues(headings),
    ...missingSectionIssues(headings, options.requiredSections),
  ];
  const body = sections
    .map((section) => section.text)
    .join('\n')
    .slice(0, MAX_SCAN_CHARS);
  const warnings = withReferences || options.checkReferences ? referenceWarnings(body) : [];
  return { issues, warnings };
}
