import { anchorMessageId, type ChatRun, type ChatTimelineItem } from './model';

export type OutlineTone = 'running' | 'warning' | 'success' | 'danger' | 'muted';

export interface OutlineEntry {
  id: string;
  /** 点击目录后滚动定位的消息锚点。 */
  anchorId: string;
  title: string;
  statusLabel?: string;
  statusTone?: OutlineTone;
}

export interface OutlineOptions {
  activeRunId?: string | null;
  waitingApproval?: boolean;
  titleLimit?: number;
}

function firstLine(text: string | undefined, limit: number): string {
  const line =
    (text ?? '')
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find(Boolean) ?? '';
  if (line.length <= limit) return line;
  return `${line.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}

function timeFallback(ts: number | undefined, index: number): string {
  if (!ts) return `第 ${index + 1} 轮`;
  const date = new Date(ts);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function statusOf(
  run: ChatRun | undefined,
  activeRunId: string | null | undefined,
  waitingApproval: boolean,
): Pick<OutlineEntry, 'statusLabel' | 'statusTone'> {
  if (!run) return {};
  if (run.streaming) {
    if (waitingApproval && (!activeRunId || run.message.runId === activeRunId)) {
      return { statusLabel: '等待审批', statusTone: 'warning' };
    }
    return { statusLabel: '运行中', statusTone: 'running' };
  }
  if (run.message.stopped) return { statusLabel: '已停止', statusTone: 'muted' };
  if (run.message.error) return { statusLabel: '失败', statusTone: 'danger' };
  switch (run.message.taskVerification?.status) {
    case 'verified':
      return { statusLabel: '验收通过', statusTone: 'success' };
    case 'partial':
      return { statusLabel: '部分完成', statusTone: 'warning' };
    case 'failed':
      return { statusLabel: '验收未通过', statusTone: 'danger' };
    default:
      return { statusLabel: '完成', statusTone: 'muted' };
  }
}

function fallbackTitle(run: ChatRun | undefined, ts: number | undefined, index: number, limit: number): string {
  const objective = firstLine(run?.message.taskVerification?.objective, limit);
  if (objective) return objective;
  const content = firstLine(run?.message.content, limit);
  if (content) return content;
  return timeFallback(ts, index);
}

/** 从聊天时间线派生按用户目标分组的会话目录，不读取任何工具步骤。 */
export function buildSessionOutline(timeline: ChatTimelineItem[], options: OutlineOptions = {}): OutlineEntry[] {
  const limit = options.titleLimit ?? 44;
  const entries: OutlineEntry[] = [];
  let turnIndex = 0;
  for (const item of timeline) {
    if (item.kind !== 'turn') continue;
    const firstRun = item.runs[0];
    const anchorId = item.user?.id ?? (firstRun ? anchorMessageId(firstRun.message) : null);
    if (!anchorId) continue;
    const lastRun = item.runs.at(-1);
    const ts = item.user?.ts ?? lastRun?.message.ts;
    const userTitle = firstLine(item.user?.content, limit) || (item.user?.images?.length ? '图片消息' : '');
    entries.push({
      id: item.id,
      anchorId,
      title: userTitle || fallbackTitle(lastRun, ts, turnIndex, limit),
      ...statusOf(lastRun, options.activeRunId, options.waitingApproval === true),
    });
    turnIndex++;
  }
  return entries;
}
