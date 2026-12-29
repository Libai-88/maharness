/**
 * core/skills/usage.ts —— 技能用量台账（索引展示次数 / 正文读取次数 / token）
 * 从 index.ts 拆出：写盘失败不影响对话，定时 flush 且 unref，不拖住进程退出。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

export interface UsageRow {
  indexShown: number;
  reads: number;
  bodyTokens: number;
  lastReadAt?: number;
}

export interface UsageLedger {
  row(name: string): UsageRow;
  all(): Record<string, UsageRow>;
  markDirty(): void;
  flush(): void;
  stop(): void;
}

export function createUsageLedger(dataDir: string, usageFile: string): UsageLedger {
  let usage: Record<string, UsageRow> = {};
  try {
    const parsed = JSON.parse(readFileSync(usageFile, 'utf-8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) usage = parsed as Record<string, UsageRow>;
  } catch {
    usage = {};
  }
  let dirty = false;
  const row = (name: string): UsageRow => {
    const cur = usage[name];
    if (
      !cur ||
      typeof cur !== 'object' ||
      !Number.isFinite(cur.indexShown) ||
      !Number.isFinite(cur.reads) ||
      !Number.isFinite(cur.bodyTokens)
    )
      usage[name] = { indexShown: 0, reads: 0, bodyTokens: 0 };
    return usage[name];
  };
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(usageFile, JSON.stringify(usage, null, 2), 'utf-8');
    } catch {
      /* 台账写盘失败不影响对话 */
    }
  };
  const timer = setInterval(flush, 15_000);
  (timer as { unref?: () => void }).unref?.();
  return {
    row,
    all: () => usage,
    markDirty: () => {
      dirty = true;
    },
    flush,
    stop: () => clearInterval(timer),
  };
}
