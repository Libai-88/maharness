/** 快照轮次摘要；从 WorkspaceSnapshots 拆出，避免主类越过行数阈值。 */
import { join } from 'node:path';
import { diffIndexes } from './snapshot-index';
import { manifestFiles, type SnapshotLayout, type SnapshotTurn, type SnapshotTurnList } from './workspace-snapshot-types';

export function listSnapshotTurns(layout: SnapshotLayout, runId: string): SnapshotTurnList {
  const meta = layout.meta(runId);
  const turns: SnapshotTurn[] = [];
  for (const turn of layout.turnNumbers(runId).sort((a, b) => a - b)) {
    const dir = layout.turnDir(runId, turn);
    const start = layout.readManifest(join(dir, 'start.json'), 'start');
    if (!start) continue;
    const end = layout.readManifest(join(dir, 'end.json'), 'end');
    const changed = end
      ? typeof end.changedFiles === 'number'
        ? end.changedFiles
        : diffIndexes(manifestFiles(start), manifestFiles(end)).length
      : 0;
    const complete = !!end && start.complete && end.complete;
    turns.push({
      turn,
      startedAt: start.createdAt,
      ...(end ? { endedAt: end.createdAt } : {}),
      files: start.files.length,
      changedFiles: changed,
      complete,
      restorable: complete && !meta?.disabled,
      ...(meta?.disabled ? { reason: meta.disabled } : !end ? { reason: '本轮尚未结束，不能回滚' } : {}),
    });
  }
  return {
    enabled: !meta?.disabled,
    retentionTurns: layout.config.maxTurns,
    ...(meta?.disabled ? { reason: meta.disabled } : {}),
    ...(meta?.lastError ? { lastError: meta.lastError, lastErrorAt: meta.lastErrorAt } : {}),
    turns,
  };
}
