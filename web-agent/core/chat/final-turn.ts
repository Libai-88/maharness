/** 最后一轮：恢复后的剩余预算可能只有 1 轮，本地 turn 仍从 0 开始。 */
export function isFinalTurn(turn: number, maxTurns: number, resumeRemaining?: boolean): boolean {
  return turn + 1 >= maxTurns && (turn > 0 || resumeRemaining === true);
}
