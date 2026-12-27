/**
 * 成本预算告警与成本归因导出（对标 Helicone cost budgets / Langfuse usage export）。
 * 仅基于本地 SQLite runs 聚合，预算配置与告警去重状态原子写入本地 JSON 文件；
 * 同周期同阈值只告警一次，用户关闭单条告警后不会在本周期内复活，新周期自动重新计算。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface CostBudgetConfig {
  monthlyLimitUsd: number;
  dailyLimitUsd: number;
  warnThresholdsPct: number[];
}

export interface BudgetRunItem {
  createdAt: number;
  cost: number;
  tokensIn?: number;
  tokensOut?: number;
  model?: string;
  providerId?: string;
  sessionId?: string;
}

export interface CostBudgetAlert {
  id: string;
  dedupeKey: string;
  kind: 'monthly' | 'daily';
  thresholdPct: number;
  severity: 'warning' | 'critical';
  usedPct: number;
  usedUsd: number;
  limitUsd: number;
  periodKey: string;
  triggeredAt: number;
}

export interface BudgetEvaluation {
  status: 'ok' | 'watch' | 'warning' | 'exceeded';
  monthCost: number;
  dayCost: number;
  monthLimitUsd: number;
  dayLimitUsd: number;
  monthPct: number;
  dayPct: number;
  monthRemainingUsd: number;
  dayRemainingUsd: number;
  triggered: CostBudgetAlert[];
}

interface BudgetStoreFile {
  config: CostBudgetConfig;
  alerts: CostBudgetAlert[];
  triggeredKeys: string[];
}

const STORE_FILE = 'cost-budget-alerts.json';
const MAX_ALERTS = 200;

export function defaultCostBudgetConfig(): CostBudgetConfig {
  return { monthlyLimitUsd: 0, dailyLimitUsd: 0, warnThresholdsPct: [50, 80, 100] };
}

export function sanitizeCostBudgetConfig(input: unknown): CostBudgetConfig {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const num = (v: unknown, def: number) => {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(1_000_000, Math.round(n * 1e6) / 1e6) : def;
  };
  const rawThresholds = Array.isArray(raw.warnThresholdsPct) ? raw.warnThresholdsPct : [50, 80, 100];
  const set = new Set<number>();
  for (const t of rawThresholds) {
    const n = typeof t === 'number' ? t : Number(t);
    if (Number.isFinite(n) && n >= 1 && n <= 100) set.add(Math.round(n));
  }
  return {
    monthlyLimitUsd: num(raw.monthlyLimitUsd, 0),
    dailyLimitUsd: num(raw.dailyLimitUsd, 0),
    warnThresholdsPct: [...set].sort((a, b) => a - b).slice(0, 6),
  };
}

function round4(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}

function periodKeys(now: number): { monthKey: string; dayKey: string; monthStart: number; dayStart: number } {
  const d = new Date(now);
  const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return {
    monthKey: `${d.getFullYear()}-${mm}`,
    dayKey: `${d.getFullYear()}-${mm}-${dd}`,
    monthStart,
    dayStart,
  };
}

function buildAlertsForKind(
  kind: 'monthly' | 'daily',
  used: number,
  limit: number,
  periodKey: string,
  thresholds: readonly number[],
  now: number,
): CostBudgetAlert[] {
  if (limit <= 0) return [];
  const usedPct = Math.round((used / limit) * 1000) / 10;
  const out: CostBudgetAlert[] = [];
  for (const pct of thresholds) {
    if (usedPct < pct) continue;
    const dedupeKey = `${kind}:${periodKey}:${pct}`;
    out.push({
      id: createHash('sha256').update(dedupeKey).digest('hex').slice(0, 16),
      dedupeKey,
      kind,
      thresholdPct: pct,
      severity: pct >= 100 ? 'critical' : 'warning',
      usedPct,
      usedUsd: round4(used),
      limitUsd: limit,
      periodKey,
      triggeredAt: now,
    });
  }
  return out;
}

export function evaluateCostBudget(runs: readonly BudgetRunItem[], cfg: CostBudgetConfig, now = Date.now()): BudgetEvaluation {
  const p = periodKeys(now);
  let monthCost = 0;
  let dayCost = 0;
  for (const r of runs) {
    if (!Number.isFinite(r.createdAt) || r.createdAt < p.monthStart) continue;
    const c = Number.isFinite(r.cost) ? Math.max(0, r.cost) : 0;
    monthCost += c;
    if (r.createdAt >= p.dayStart) dayCost += c;
  }
  monthCost = round4(monthCost);
  dayCost = round4(dayCost);
  const monthPct = cfg.monthlyLimitUsd > 0 ? Math.round((monthCost / cfg.monthlyLimitUsd) * 1000) / 10 : 0;
  const dayPct = cfg.dailyLimitUsd > 0 ? Math.round((dayCost / cfg.dailyLimitUsd) * 1000) / 10 : 0;
  const maxPct = Math.max(cfg.monthlyLimitUsd > 0 ? monthPct : 0, cfg.dailyLimitUsd > 0 ? dayPct : 0);
  const status: BudgetEvaluation['status'] = maxPct >= 100 ? 'exceeded' : maxPct >= 80 ? 'warning' : maxPct >= 50 ? 'watch' : 'ok';
  const triggered = [
    ...buildAlertsForKind('monthly', monthCost, cfg.monthlyLimitUsd, p.monthKey, cfg.warnThresholdsPct, now),
    ...buildAlertsForKind('daily', dayCost, cfg.dailyLimitUsd, p.dayKey, cfg.warnThresholdsPct, now),
  ];
  return {
    status,
    monthCost,
    dayCost,
    monthLimitUsd: cfg.monthlyLimitUsd,
    dayLimitUsd: cfg.dailyLimitUsd,
    monthPct,
    dayPct,
    monthRemainingUsd: cfg.monthlyLimitUsd > 0 ? Math.max(0, round4(cfg.monthlyLimitUsd - monthCost)) : 0,
    dayRemainingUsd: cfg.dailyLimitUsd > 0 ? Math.max(0, round4(cfg.dailyLimitUsd - dayCost)) : 0,
    triggered,
  };
}

export class CostBudgetStore {
  private state: BudgetStoreFile;

  constructor(private readonly filePath: string) {
    this.state = this.load();
  }

  static forDataDir(dataDir: string): CostBudgetStore {
    return new CostBudgetStore(join(dataDir, STORE_FILE));
  }

  private load(): BudgetStoreFile {
    const fallback: BudgetStoreFile = { config: defaultCostBudgetConfig(), alerts: [], triggeredKeys: [] };
    if (!existsSync(this.filePath)) return fallback;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<BudgetStoreFile>;
      return {
        config: sanitizeCostBudgetConfig(raw.config),
        alerts: Array.isArray(raw.alerts) ? (raw.alerts as CostBudgetAlert[]) : [],
        triggeredKeys: Array.isArray(raw.triggeredKeys) ? raw.triggeredKeys.map(String) : [],
      };
    } catch {
      return fallback;
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    renameSync(tmp, this.filePath);
  }

  getConfig(): CostBudgetConfig {
    return this.state.config;
  }

  saveConfig(input: unknown): CostBudgetConfig {
    this.state.config = sanitizeCostBudgetConfig(input);
    this.persist();
    return this.state.config;
  }

  syncAlerts(runs: readonly BudgetRunItem[], now = Date.now()): { evaluation: BudgetEvaluation; alerts: CostBudgetAlert[]; added: number } {
    const evaluation = evaluateCostBudget(runs, this.state.config, now);
    const seen = new Set(this.state.triggeredKeys);
    let added = 0;
    for (const item of evaluation.triggered) {
      if (seen.has(item.dedupeKey)) continue;
      seen.add(item.dedupeKey);
      this.state.triggeredKeys.push(item.dedupeKey);
      this.state.alerts.unshift(item);
      added++;
    }
    if (this.state.alerts.length > MAX_ALERTS) this.state.alerts.length = MAX_ALERTS;
    if (this.state.triggeredKeys.length > 2000) this.state.triggeredKeys = this.state.triggeredKeys.slice(-2000);
    if (added > 0) this.persist();
    return { evaluation, alerts: [...this.state.alerts], added };
  }

  dismiss(id: string): boolean {
    const before = this.state.alerts.length;
    this.state.alerts = this.state.alerts.filter((a) => a.id !== id);
    if (this.state.alerts.length !== before) this.persist();
    return this.state.alerts.length !== before;
  }
}

export type CostGroupBy = 'day' | 'model' | 'provider' | 'session';

export interface CostAttributionRow {
  key: string;
  runs: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  sharePct: number;
  avgCostUsd: number;
}

function attributionKeyOf(r: BudgetRunItem, groupBy: CostGroupBy): string {
  if (groupBy === 'model') return r.model || 'unknown';
  if (groupBy === 'provider') return r.providerId || 'unknown';
  if (groupBy === 'session') return r.sessionId || 'unknown';
  return new Date(r.createdAt).toISOString().slice(0, 10);
}

/** 按 天/模型/供应商/会话 归因导出（RFC 4180 + UTF-8 BOM + 防公式注入）。 */
export function buildCostAttribution(
  runs: readonly BudgetRunItem[],
  groupBy: CostGroupBy = 'model',
  from?: number,
  to?: number,
): CostAttributionRow[] {
  const buckets = new Map<string, { runs: number; tokensIn: number; tokensOut: number; cost: number }>();
  for (const r of runs) {
    if (from !== undefined && r.createdAt < from) continue;
    if (to !== undefined && r.createdAt > to) continue;
    const key = attributionKeyOf(r, groupBy);
    const b = buckets.get(key) ?? { runs: 0, tokensIn: 0, tokensOut: 0, cost: 0 };
    b.runs++;
    b.tokensIn += r.tokensIn ?? 0;
    b.tokensOut += r.tokensOut ?? 0;
    b.cost += Number.isFinite(r.cost) ? Math.max(0, r.cost) : 0;
    buckets.set(key, b);
  }
  const totalCost = [...buckets.values()].reduce((s, b) => s + b.cost, 0);
  return [...buckets.entries()]
    .map(([key, b]) => ({
      key,
      runs: b.runs,
      tokensIn: b.tokensIn,
      tokensOut: b.tokensOut,
      costUsd: round4(b.cost),
      sharePct: totalCost > 0 ? Math.round((b.cost / totalCost) * 1000) / 10 : 0,
      avgCostUsd: b.runs > 0 ? Math.round((b.cost / b.runs) * 1e6) / 1e6 : 0,
    }))
    .sort((a, b) => b.costUsd - a.costUsd || a.key.localeCompare(b.key));
}

function csvCell(value: string | number): string {
  const raw = String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function costAttributionCsv(rows: readonly CostAttributionRow[], groupBy: CostGroupBy): string {
  const header = [`group_by_${groupBy}`, 'runs', 'tokens_in', 'tokens_out', 'cost_usd', 'share_pct', 'avg_cost_usd'];
  const lines = rows.map((r) => [r.key, r.runs, r.tokensIn, r.tokensOut, r.costUsd, r.sharePct, r.avgCostUsd].map(csvCell).join(','));
  return `﻿${[header.map(csvCell).join(','), ...lines].join('\r\n')}\r\n`;
}
