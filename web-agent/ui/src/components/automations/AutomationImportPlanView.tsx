import type { AutomationImportAction, AutomationImportPlan } from '../../automation-import-types';
import { Notice } from '../settings-common';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';

const ACTION_LABELS: Record<AutomationImportAction, string> = {
  add: '新增',
  skip: '跳过',
  replace: '替换已有',
  copy: '复制为新项',
};

function allowedActions(kind: 'new' | 'conflict'): AutomationImportAction[] {
  return kind === 'conflict' ? ['skip', 'replace', 'copy'] : ['add', 'skip'];
}

export function AutomationPlanSummary({ plan }: { plan: AutomationImportPlan }) {
  const cells = [
    { label: '新增', value: plan.counts.add },
    { label: '替换', value: plan.counts.replace },
    { label: '复制', value: plan.counts.copy },
    { label: '跳过', value: plan.counts.skip },
  ];
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-muted/25 p-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
        {cells.map((cell) => (
          <span key={cell.label}>
            <span className="text-muted-foreground">{cell.label} </span>
            <b>{cell.value}</b>
          </span>
        ))}
        <span className="text-muted-foreground">共 {plan.items.length} 项</span>
      </div>
      <Notice>导入不会直接启用：所有新增、替换或复制的自动化都会进入「待确认」草稿，需在时刻表逐项确认后才会开始值守。</Notice>
      {plan.warnings.length > 0 && (
        <ul className="list-disc pl-4 text-[11px] leading-relaxed text-muted-foreground">
          {plan.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PlanItem({
  item,
  selected,
  busy,
  onDecide,
}: {
  item: AutomationImportPlan['items'][number];
  selected: AutomationImportAction;
  busy: boolean;
  onDecide: (sourceId: string, action: AutomationImportAction) => void;
}) {
  return (
    <li data-testid={`automation-import-item-${item.sourceId}`} className="rounded-xl border border-border/60 px-2.5 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] ${
            item.kind === 'conflict' ? 'bg-state-attention text-foreground/85' : 'bg-muted text-muted-foreground'
          }`}
        >
          {item.kind === 'conflict' ? '冲突' : '新项'}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium" title={item.name}>
          {item.name}
        </span>
        <Select value={selected} disabled={busy} onValueChange={(value) => onDecide(item.sourceId, value as AutomationImportAction)}>
          <SelectTrigger className="h-7 w-36" aria-label={`导入决策：${item.name}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {allowedActions(item.kind).map((action) => (
              <SelectItem key={action} value={action}>
                {ACTION_LABELS[action]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {item.kind === 'conflict' && item.existingName && (
        <p className="mt-1 text-[11px] text-muted-foreground">已有项：{item.existingName}</p>
      )}
      {item.warnings.length > 0 && (
        <ul className="mt-1 list-disc pl-4 text-[11px] leading-relaxed text-muted-foreground">
          {item.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function AutomationPlanItems({
  plan,
  resolutions,
  busy,
  onDecide,
}: {
  plan: AutomationImportPlan;
  resolutions: Record<string, AutomationImportAction>;
  busy: boolean;
  onDecide: (sourceId: string, action: AutomationImportAction) => void;
}) {
  return (
    <div data-testid="automation-import-plan" className="flex max-h-64 flex-col gap-2 overflow-y-auto pr-1">
      <ul className="flex flex-col gap-2">
        {plan.items.map((item) => (
          <PlanItem key={item.sourceId} item={item} selected={resolutions[item.sourceId] ?? item.action} busy={busy} onDecide={onDecide} />
        ))}
      </ul>
    </div>
  );
}
