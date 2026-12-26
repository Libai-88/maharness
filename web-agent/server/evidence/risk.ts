import type { EvidenceRiskTag, RiskPolicyHint } from '../../contracts/api';

export interface RiskToolSignal {
  name: string;
  sideEffect?: string | null;
  sideEffectOutcome?: string | null;
  failed?: boolean;
}

export interface RiskInput {
  kind: 'run' | 'change';
  tools: RiskToolSignal[];
  files?: { path: string; hash?: string | null }[];
  diffText?: string;
  artifactKinds?: string[];
}

const KERNEL_RE = /^(kernel|core|server|web-agent\/(server|core|kernel))\//;
const SECURITY_RE = /(auth|security|sandbox|secret|permission|credential|approval)/i;
const UI_RE = /^(ui\/|web-agent\/ui\/)/;
const DOC_RE = /(^docs\/|\.mdx?$|readme)/i;
const EXTERNAL_TOOL_RE = /(fetch|http|web|search|mcp|browser|shell|exec|command|bash|powershell|open_url)/i;
const EXTERNAL_READ_RE = /(fetch|web|search|mcp|browser|read_url|open_url)/i;
const WRITE_TOOL_RE = /(write|edit|apply|patch|delete|move|rename|create_file)/i;
const MUTATION_HINT_RE = /(material|file|doc|sheet|presentation)/i;
const WRITE_SIDE_EFFECTS = new Set(['write', 'external', 'irreversible']);
const HIGH_TAGS = new Set<EvidenceRiskTag>([
  'framework_kernel',
  'security_sensitive',
  'external_side_effect',
  'automation_external_trigger',
  'prompt_injection_sensitive',
]);

const AUTOMATION_WRITE_RE =
  /(写入|生成|导出|保存|修改|删除|覆盖|发送|上传|发布|推送|部署|安装|执行命令|运行脚本|\b(?:write|edit|delete|remove|send|upload|publish|deploy|install|push|exec)\b)/i;
const AUTOMATION_EXTERNAL_RE = /(网页|网址|链接|抓取|爬取|监控|https?:\/\/|\b(?:url|fetch|scrape|rss|crawl)\b)/i;
const AUTOMATION_SECRET_RE = /(密钥|密码|凭据|令牌|账号|登录|\b(?:token|secret|password|credential)\b)/i;

function fileTags(files: { path: string; hash?: string | null }[]): EvidenceRiskTag[] {
  if (!files.length) return [];
  const tags: EvidenceRiskTag[] = [];
  if (files.some((file) => KERNEL_RE.test(file.path))) tags.push('framework_kernel');
  if (files.some((file) => SECURITY_RE.test(file.path))) tags.push('security_sensitive');
  if (files.some((file) => UI_RE.test(file.path))) tags.push('ui_behavior');
  if (files.every((file) => DOC_RE.test(file.path))) tags.push('docs_only');
  return tags;
}

function toolTags(tools: RiskToolSignal[]): EvidenceRiskTag[] {
  const tags: EvidenceRiskTag[] = [];
  const names = tools.map((tool) => tool.name);
  if (tools.some((tool) => (tool.sideEffect && WRITE_SIDE_EFFECTS.has(tool.sideEffect)) || EXTERNAL_TOOL_RE.test(tool.name))) {
    tags.push('external_side_effect');
  }
  if (names.some((name) => EXTERNAL_READ_RE.test(name))) tags.push('prompt_injection_sensitive');
  if (tools.some((tool) => WRITE_TOOL_RE.test(tool.name) && MUTATION_HINT_RE.test(tool.name))) tags.push('material_mutation');
  if (names.some((name) => SECURITY_RE.test(name))) tags.push('security_sensitive');
  if (names.some((name) => /external_agent/.test(name))) tags.push('external_agent');
  return tags;
}

function sizeTag(input: RiskInput): EvidenceRiskTag[] {
  const lines = input.diffText ? input.diffText.split('\n').length : 0;
  return lines > 500 || (input.files?.length ?? 0) > 20 ? ['generated_large_diff'] : [];
}

const CHECKS: Record<EvidenceRiskTag, { recommended: string[]; required: string[] }> = {
  framework_kernel: { recommended: ['targeted review'], required: ['quality gate'] },
  security_sensitive: { recommended: ['permission review'], required: ['security check'] },
  external_side_effect: { recommended: ['side-effect check'], required: [] },
  material_mutation: { recommended: ['material version check'], required: [] },
  automation_external_trigger: { recommended: ['trigger source review', 'side-effect check'], required: [] },
  external_agent: { recommended: ['review external agent change'], required: [] },
  prompt_injection_sensitive: { recommended: ['external input review'], required: [] },
  generated_large_diff: { recommended: ['diff summary review'], required: [] },
  docs_only: { recommended: [], required: [] },
  ui_behavior: { recommended: ['UI smoke test'], required: [] },
  unknown: { recommended: ['manual verification'], required: [] },
};

const TAG_REASONS: Record<EvidenceRiskTag, string> = {
  framework_kernel: '改动涉及框架核心或服务端代码',
  security_sensitive: '出现权限、安全、密钥或沙箱相关信号',
  external_side_effect: '存在外部副作用或网络/命令类工具',
  material_mutation: '存在文件或材料写入信号',
  automation_external_trigger: '由网址或工作区文件变化自动触发，可能在你不操作时执行',
  external_agent: '结果来自外部代理进程，成本与输出由其自行报告',
  prompt_injection_sensitive: '工具会读取外部网页、搜索或 MCP 内容',
  generated_large_diff: 'diff 行数或变更文件数较大',
  docs_only: '变更仅涉及文档',
  ui_behavior: '变更涉及用户可见界面',
  unknown: '证据不足，无法判断风险等级',
};

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function collectChecks(tags: EvidenceRiskTag[]) {
  const recommended = unique(tags.flatMap((tag) => CHECKS[tag].recommended));
  const required = unique(tags.flatMap((tag) => CHECKS[tag].required));
  return { recommended, required };
}

function levelOf(tags: EvidenceRiskTag[]): RiskPolicyHint['level'] {
  if (tags.some((tag) => HIGH_TAGS.has(tag))) return 'high';
  if (tags.includes('unknown')) return 'unknown';
  if (tags.length === 0 || tags.every((tag) => tag === 'docs_only')) return 'low';
  return 'medium';
}

export function classifyRisk(input: RiskInput): RiskPolicyHint {
  const tags = unique([...fileTags(input.files ?? []), ...toolTags(input.tools), ...sizeTag(input)]);
  if (input.kind === 'run' && !input.tools.length && !(input.artifactKinds ?? []).length) tags.push('unknown');
  if (!tags.length) tags.push('docs_only');
  const level = levelOf(tags);
  const { recommended, required } = collectChecks(tags);
  const evidenceRefs = unique([
    ...(input.files ?? []).slice(0, 8).map((file) => `file:${file.path}`),
    ...input.tools.slice(0, 8).map((tool) => `tool:${tool.name}`),
  ]);
  return {
    version: 'risk-rules-v1',
    level,
    tags,
    reasons: unique(tags.map((tag) => TAG_REASONS[tag])),
    evidenceRefs,
    confidence: tags.includes('unknown') ? 0.4 : 0.9,
    recommendedChecks: recommended,
    requiredChecks: required,
    reviewProfile: level === 'high' ? 'full' : level === 'medium' ? 'targeted' : 'none',
    evidenceDisplayHint: input.kind === 'change' ? 'full_pack' : level === 'low' ? 'summary' : 'evidence_refs',
  };
}

export interface AutomationRiskInput {
  prompt: string;
  trigger: { type: string };
}

/** 自动化创建/确认前的确定性风险提示：只给建议，不改变确认状态与审批边界。 */
export function classifyAutomationRisk(input: AutomationRiskInput): RiskPolicyHint {
  const tags: EvidenceRiskTag[] = [];
  const triggerType = typeof input.trigger?.type === 'string' ? input.trigger.type : 'manual';
  const prompt = typeof input.prompt === 'string' ? input.prompt : '';
  if (triggerType === 'url' || triggerType === 'file') tags.push('automation_external_trigger');
  if (triggerType === 'url' || AUTOMATION_EXTERNAL_RE.test(prompt)) tags.push('prompt_injection_sensitive');
  if (AUTOMATION_WRITE_RE.test(prompt)) tags.push('external_side_effect');
  if (AUTOMATION_SECRET_RE.test(prompt)) tags.push('security_sensitive');
  const uniqueTags = unique(tags);
  const level = levelOf(uniqueTags);
  const { recommended, required } = collectChecks(uniqueTags);
  return {
    version: 'risk-rules-v1',
    level,
    tags: uniqueTags,
    reasons: uniqueTags.map((tag) => TAG_REASONS[tag]),
    evidenceRefs: [`trigger:${triggerType}`],
    confidence: 0.9,
    recommendedChecks: recommended,
    requiredChecks: required,
    reviewProfile: level === 'high' ? 'full' : level === 'medium' ? 'targeted' : 'none',
    evidenceDisplayHint: 'summary',
  };
}
