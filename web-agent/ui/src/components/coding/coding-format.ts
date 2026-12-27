// ui/src/components/coding/coding-format.ts —— 编码会话面板的纯格式化与文案 helper。
import type { CodingRoundWire, CodingSessionWire } from '../../generated/contracts';

export function shortSha(value?: string | null): string {
  return value ? value.slice(0, 8) : '—';
}

export function formatWhen(ts?: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function sessionStatusLabel(status: CodingSessionWire['status']): string {
  if (status === 'active') return '进行中';
  if (status === 'merged') return '已合并';
  if (status === 'deleted') return '已清理';
  return '失败';
}

export function roundStatusLabel(status: CodingRoundWire['status']): string {
  if (status === 'running') return '进行中';
  if (status === 'completed') return '已提交';
  if (status === 'no_changes') return '无变更';
  if (status === 'rolled_back') return '已回滚';
  return '失败';
}

export function conflictFilesOf(error: unknown): string[] {
  const detail = (error as { detail?: { details?: { conflicts?: unknown } } } | null)?.detail;
  const conflicts = detail?.details?.conflicts;
  return Array.isArray(conflicts) ? conflicts.filter((item): item is string => typeof item === 'string') : [];
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function runningRoundOf(rounds: CodingRoundWire[]): CodingRoundWire | undefined {
  return rounds.find((round) => round.status === 'running');
}

export function roundHint(round: CodingRoundWire): string {
  if (round.status === 'running') {
    return round.agent === 'host'
      ? '手动轮次进行中：在 worktree 修改后点「提交本轮」，未修改会记为无变更。'
      : '本地引擎执行中，完成后自动提交并刷新。';
  }
  if (round.status === 'failed') return round.error || '本轮失败';
  if (round.status === 'no_changes') return round.summary || '本轮没有文件变更';
  if (round.status === 'rolled_back') return '已回滚到本轮之前：本轮及之后的提交已从会话分支撤销';
  return round.summary || round.objective;
}
