import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { type CostGroupBy, downloadCostCsv, observabilityApi } from '../../observability-api';
import type { CostAttributionItem, CostBudgetView } from '../../observability-types';
import { Notice } from '../settings-common';

const STATUS_LABEL: Record<string, string> = { ok: '预算充足', watch: '接近观察线', warning: '已触发预警', exceeded: '已超预算' };
const GROUPS: { value: CostGroupBy; label: string }[] = [
  { value: 'model', label: '按模型' },
  { value: 'provider', label: '按供应商' },
  { value: 'session', label: '按会话' },
  { value: 'day', label: '按日期' },
];

type BudgetDraft = { monthly: string; daily: string; thresholds: string };

function BudgetConfigEditor({ draft, setDraft, onSave }: { draft: BudgetDraft; setDraft: (d: BudgetDraft) => void; onSave: () => void }) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="budget-monthly">月度限额（USD，0 不限）</FieldLabel>
          <Input id="budget-monthly" value={draft.monthly} onChange={(e) => setDraft({ ...draft, monthly: e.target.value })} />
        </Field>
        <Field>
          <FieldLabel htmlFor="budget-daily">日度限额（USD，0 不限）</FieldLabel>
          <Input id="budget-daily" value={draft.daily} onChange={(e) => setDraft({ ...draft, daily: e.target.value })} />
        </Field>
        <Field>
          <FieldLabel htmlFor="budget-thresholds">告警阈值百分比（逗号分隔）</FieldLabel>
          <Input id="budget-thresholds" value={draft.thresholds} onChange={(e) => setDraft({ ...draft, thresholds: e.target.value })} />
        </Field>
      </div>
      <div>
        <Button type="button" size="sm" onClick={onSave}>
          保存预算与阈值
        </Button>
      </div>
    </>
  );
}

function AttributionToolbar({
  groupBy,
  setGroupBy,
  onExport,
}: {
  groupBy: CostGroupBy;
  setGroupBy: (g: CostGroupBy) => void;
  onExport: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap gap-1.5">
        {GROUPS.map((g) => (
          <Button
            key={g.value}
            type="button"
            size="sm"
            variant={groupBy === g.value ? 'default' : 'outline'}
            aria-pressed={groupBy === g.value}
            onClick={() => setGroupBy(g.value)}
          >
            {g.label}
          </Button>
        ))}
      </div>
      <Button type="button" size="sm" variant="outline" onClick={onExport}>
        <Download className="mr-1 h-3.5 w-3.5" />
        导出归因 CSV
      </Button>
    </div>
  );
}

function AttributionTable({
  groupBy,
  setGroupBy,
  rows,
  onExport,
}: {
  groupBy: CostGroupBy;
  setGroupBy: (g: CostGroupBy) => void;
  rows: CostAttributionItem[];
  onExport: () => void;
}) {
  return (
    <>
      <AttributionToolbar groupBy={groupBy} setGroupBy={setGroupBy} onExport={onExport} />
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动成本归因表需要键盘聚焦才能横向/纵向滚动 */}
      <section className="max-h-56 overflow-auto" aria-label="成本归因表滚动区" tabIndex={0}>
        <table className="w-full min-w-[420px] text-left text-xs">
          <thead className="bg-card text-muted-foreground">
            <tr>
              <th scope="col" className="py-1.5">
                维度
              </th>
              <th scope="col" className="px-2">
                运行数
              </th>
              <th scope="col" className="px-2">
                Token
              </th>
              <th scope="col" className="px-2">
                成本
              </th>
              <th scope="col">占比</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-t border-border/50">
                <td className="max-w-40 truncate py-1.5 font-mono">{r.key}</td>
                <td className="px-2 tabular-nums">{r.runs}</td>
                <td className="px-2 tabular-nums">{r.tokensIn + r.tokensOut}</td>
                <td className="px-2 tabular-nums">${r.costUsd.toFixed(4)}</td>
                <td className="tabular-nums">{r.sharePct}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

async function saveBudgetDraft(draft: BudgetDraft, groupBy: CostGroupBy, reload: (g: CostGroupBy) => Promise<void>) {
  const list = draft.thresholds
    .split(/[,，\s]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  try {
    await observabilityApi.saveBudget({
      monthlyLimitUsd: Number(draft.monthly) || 0,
      dailyLimitUsd: Number(draft.daily) || 0,
      warnThresholdsPct: list.length ? list : [50, 80, 100],
    });
    toast.success('成本预算阈值已保存并立即评估');
    await reload(groupBy);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err));
  }
}

async function exportBudgetCsv(groupBy: CostGroupBy) {
  try {
    const name = await downloadCostCsv(groupBy);
    toast.success(`已导出归因 CSV：${name}`);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err));
  }
}

function useBudgetState(refreshToken: number) {
  const [view, setView] = useState<CostBudgetView | null>(null);
  const [draft, setDraft] = useState<BudgetDraft>({ monthly: '0', daily: '0', thresholds: '50,80,100' });
  const [groupBy, setGroupBy] = useState<CostGroupBy>('model');
  const [rows, setRows] = useState<CostAttributionItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (by: CostGroupBy) => {
    try {
      const [b, a] = await Promise.all([observabilityApi.budget(), observabilityApi.attribution(by)]);
      setView(b);
      setDraft({
        monthly: String(b.config.monthlyLimitUsd),
        daily: String(b.config.dailyLimitUsd),
        thresholds: b.config.warnThresholdsPct.join(','),
      });
      setRows(Array.isArray(a.rows) ? a.rows : []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => {
    void load(groupBy);
  }, [load, groupBy, refreshToken]);
  return { view, draft, setDraft, groupBy, setGroupBy, rows, error, load };
}

type BudgetState = ReturnType<typeof useBudgetState>;

function BudgetCardBody({
  st,
  save,
  dismiss,
  exportCsv,
}: {
  st: BudgetState;
  save: () => void;
  dismiss: (id: string) => Promise<void>;
  exportCsv: () => void;
}) {
  const { view, draft, setDraft, groupBy, setGroupBy, rows, error } = st;
  return (
    <CardContent className="flex flex-col gap-4">
      {error ? <Notice ok={false}>预算数据读取失败：{error}</Notice> : null}
      {view ? (
        <p className="text-xs text-muted-foreground">
          本月已用 <b className="text-foreground">${view.evaluation.monthCost.toFixed(4)}</b>（{view.evaluation.monthPct}%） · 今日已用{' '}
          <b className="text-foreground">${view.evaluation.dayCost.toFixed(4)}</b>（{view.evaluation.dayPct}%）
        </p>
      ) : null}
      <BudgetConfigEditor draft={draft} setDraft={setDraft} onSave={save} />
      {(view?.alerts ?? []).map((a) => (
        <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 px-3 py-2 text-xs">
          <span>
            {a.kind === 'monthly' ? '月预算' : '日预算'}已达 {a.usedPct}%（{a.thresholdPct}% 档位 · ${a.usedUsd.toFixed(2)} / ${a.limitUsd}
            ）
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => void dismiss(a.id)}>
            忽略告警
          </Button>
        </div>
      ))}
      <AttributionTable groupBy={groupBy} setGroupBy={setGroupBy} rows={rows} onExport={exportCsv} />
    </CardContent>
  );
}

export default function CostBudgetCard({ refreshToken }: { refreshToken: number }) {
  const st = useBudgetState(refreshToken);
  const { view, draft, groupBy, load } = st;
  const save = () => void saveBudgetDraft(draft, groupBy, load);
  const dismiss = async (id: string) => {
    await observabilityApi.dismissBudgetAlert(id);
    toast.success('该阈值告警已忽略（本周期不再重复提醒）');
    await load(groupBy);
  };
  const exportCsv = () => void exportBudgetCsv(groupBy);
  return (
    <Card className="settings-card" data-testid="cost-budget-card">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>成本预算告警与归因导出</CardTitle>
          {view ? (
            <Badge variant={view.evaluation.status === 'exceeded' ? 'destructive' : 'secondary'}>
              {STATUS_LABEL[view.evaluation.status]}
            </Badge>
          ) : null}
        </div>
        <CardDescription>
          对标 LiteLLM Budget / Helicone：月度与日度预算、多级阈值去重告警与忽略抑制、多维成本归因导出（防 CSV 公式注入）。
        </CardDescription>
      </CardHeader>
      <BudgetCardBody st={st} save={save} dismiss={dismiss} exportCsv={exportCsv} />
    </Card>
  );
}
