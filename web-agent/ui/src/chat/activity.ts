import { toolDisplayName } from '../voice';
import type { ChatPart } from './model';

export type ActivityPart = Extract<ChatPart, { kind: 'narration' | 'reasoning' | 'tool' }>;

export type ActivityCategory = '文件' | '命令' | '联网' | '协作' | '展示' | '其他';

export interface ActivitySummary {
  shouldFold: boolean;
  defaultExpanded: boolean;
  steps: number;
  toolCount: number;
  failedCount: number;
  categories: { label: ActivityCategory; count: number }[];
  durationMs?: number;
  latest?: { title: string; status: 'running' | 'error' | 'done' };
  headline: string;
  detail: string;
}

const CATEGORY_RULES: { label: ActivityCategory; names: string[] }[] = [
  {
    label: '文件',
    names: [
      'read_file',
      'write_file',
      'edit_file',
      'delete_file',
      'move_file',
      'list_dir',
      'glob',
      'grep',
      'read_document',
      'read_document_content',
      'create_document',
      'patch_document',
      'ocr_image',
      'ocr_pdf',
    ],
  },
  {
    label: '命令',
    names: ['powershell_execute', 'bash', 'shell', 'execute_command'],
  },
  {
    label: '联网',
    names: ['web_search', 'web_fetch', 'search_papers', 'verify_reference'],
  },
  {
    label: '协作',
    names: ['run_subagent', 'run_review', 'run_parallel'],
  },
  { label: '展示', names: ['present_view'] },
];

export function toolCategory(name: string): ActivityCategory {
  return CATEGORY_RULES.find((rule) => rule.names.includes(name))?.label ?? '其他';
}

export function fmtMs(ms?: number): string {
  if (ms === undefined) return '';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

export function argsSummary(args: unknown): string {
  if (args && typeof args === 'object') {
    const values = args as Record<string, unknown>;
    for (const key of ['path', 'command', 'query', 'url', 'pattern', 'objective', 'target']) {
      const value = values[key];
      if (typeof value === 'string' && value.trim()) {
        const text = value.replace(/\s+/g, ' ').trim();
        return text.length > 82 ? `${text.slice(0, 82)}…` : text;
      }
    }
  }
  try {
    const value = JSON.stringify(args) ?? '';
    return value.length > 90 ? `${value.slice(0, 90)}…` : value;
  } catch {
    return String(args);
  }
}

export function activityParts(parts: ChatPart[]): ActivityPart[] {
  return parts.filter((part): part is ActivityPart => part.kind === 'narration' || part.kind === 'reasoning' || part.kind === 'tool');
}

function latestActivity(parts: ActivityPart[], streaming: boolean): ActivitySummary['latest'] {
  if (!streaming) return undefined;
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index];
    if (part.kind === 'tool') {
      const title = part.tool.args
        ? `${toolDisplayName(part.tool.name)} · ${argsSummary(part.tool.args)}`
        : toolDisplayName(part.tool.name);
      const status = part.tool.status === 'error' || part.tool.ok === false ? 'error' : part.tool.status === 'running' ? 'running' : 'done';
      if (!streaming) return undefined;
      return { title, status };
    }
    if (part.kind === 'narration' && part.streaming) return { title: '整理思路', status: 'running' };
    if (part.kind === 'reasoning' && part.streaming) return { title: '思考中', status: 'running' };
  }
  return { title: '正在处理', status: 'running' };
}

export function summarizeActivity(
  parts: ChatPart[],
  options: { streaming: boolean; hasFinalText: boolean; verificationStatus?: 'verified' | 'partial' | 'failed' },
): ActivitySummary {
  const activities = activityParts(parts);
  const tools = activities.filter((part): part is Extract<ActivityPart, { kind: 'tool' }> => part.kind === 'tool');
  const failedCount = tools.filter((part) => part.tool.status === 'error' || part.tool.ok === false).length;
  const counts = new Map<ActivityCategory, number>();
  let durationMs: number | undefined;
  for (const part of tools) {
    const category = toolCategory(part.tool.name);
    counts.set(category, (counts.get(category) ?? 0) + 1);
    if (part.tool.durationMs !== undefined) durationMs = (durationMs ?? 0) + part.tool.durationMs;
  }
  const order: ActivityCategory[] = ['文件', '命令', '联网', '协作', '展示', '其他'];
  const categories = [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || order.indexOf(a.label) - order.indexOf(b.label));
  const steps = activities.length;
  const abnormal =
    failedCount > 0 ||
    options.verificationStatus === 'failed' ||
    options.verificationStatus === 'partial' ||
    (!options.streaming && !options.hasFinalText);
  const detailParts = [`共 ${steps} 步`, `工具 ${tools.length} 次`];
  if (categories.length) detailParts.push(categories.map((item) => `${item.label}×${item.count}`).join('、'));
  if (durationMs !== undefined) detailParts.push(`工具耗时 ${fmtMs(durationMs)}`);
  return {
    shouldFold: steps >= 3,
    defaultExpanded: abnormal,
    steps,
    toolCount: tools.length,
    failedCount,
    categories,
    durationMs,
    latest: latestActivity(activities, options.streaming),
    headline: options.streaming ? `正在处理 · 已进行 ${steps} 步` : `已完成 ${tools.length} 次工具调用`,
    detail: detailParts.join(' · '),
  };
}
