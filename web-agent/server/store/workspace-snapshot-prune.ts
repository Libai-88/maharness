/** 快照轮次保留与崩溃残留清理；从 WorkspaceSnapshots 拆出以保持主类精简。 */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, type SnapshotLayout } from './workspace-snapshot-types';

/** 只删完整旧轮，保留当前回滚基线；没有 end 的旧轮早两轮即清理。 */
export function pruneSnapshotTurns(layout: SnapshotLayout, runId: string, currentTurn: number): void {
  const turns = layout
    .turnNumbers(runId)
    .filter((turn) => turn < currentTurn)
    .sort((a, b) => a - b);
  const rewindFile = join(layout.runDir(runId), 'rewind.json');
  const baseline = readJson<{ turn?: number }>(rewindFile)?.turn;
  for (const turn of turns) {
    if (turn > currentTurn - 2 || turn === baseline) continue;
    const dir = layout.turnDir(runId, turn);
    if (existsSync(join(dir, 'end.json'))) continue;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 单个旧轮清理失败不阻断新快照 */
    }
  }
  const keep = Math.max(1, layout.config.maxTurns - 1);
  const complete = turns.filter((turn) => existsSync(join(layout.turnDir(runId, turn), 'end.json')));
  let excess = complete.length - keep;
  if (excess <= 0) return;
  for (const turn of complete) {
    if (excess <= 0) break;
    if (turn === baseline) continue;
    try {
      rmSync(layout.turnDir(runId, turn), { recursive: true, force: true });
      excess--;
    } catch {
      /* 单个旧轮清理失败不阻断新快照 */
    }
  }
  if (typeof baseline === 'number' && !existsSync(join(layout.turnDir(runId, baseline), 'start.json'))) {
    rmSync(rewindFile, { force: true });
  }
}
