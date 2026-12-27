import { Download, RefreshCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface AuditDraft {
  q: string;
  outcome: string;
  capability: string;
  range: string;
}

const OUTCOME_OPTIONS: [string, string][] = [
  ['', '全部结果'],
  ['denied', '拒绝 denied'],
  ['granted', '放行 granted'],
  ['connected', '连接 connected'],
  ['disconnected', '断开 disconnected'],
];

const RANGE_OPTIONS: [string, string][] = [
  ['all', '全部时间'],
  ['1h', '最近 1 小时'],
  ['24h', '最近 24 小时'],
  ['7d', '最近 7 天'],
  ['30d', '最近 30 天'],
];

function SelectField({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: [string, string][];
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-9 rounded-md border border-input bg-background px-2.5 text-sm text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      {options.map(([optionValue, text]) => (
        <option key={optionValue} value={optionValue}>
          {text}
        </option>
      ))}
    </select>
  );
}

function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="relative min-w-52 flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        aria-label="搜索审计"
        placeholder="搜索主体 / 能力 / 对象 / 原因"
        className="pl-8"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function ExportButtons({ exporting, onExport }: { exporting: 'csv' | 'json' | null; onExport: (format: 'csv' | 'json') => void }) {
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => onExport('csv')} disabled={!!exporting}>
        <Download />
        {exporting === 'csv' ? '导出中…' : '导出 CSV'}
      </Button>
      <Button type="button" size="sm" variant="outline" onClick={() => onExport('json')} disabled={!!exporting}>
        <Download />
        {exporting === 'json' ? '导出中…' : '导出 JSON'}
      </Button>
    </>
  );
}

export default function AuditFilters({
  draft,
  capabilities,
  loading,
  exporting,
  onChange,
  onSubmit,
  onReset,
  onExport,
}: {
  draft: AuditDraft;
  capabilities: string[];
  loading: boolean;
  exporting: 'csv' | 'json' | null;
  onChange: (next: AuditDraft) => void;
  onSubmit: () => void;
  onReset: () => void;
  onExport: (format: 'csv' | 'json') => void;
}) {
  const capabilityOptions: [string, string][] = [['', '全部能力'], ...capabilities.map((item): [string, string] => [item, item])];
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <SearchField value={draft.q} onChange={(q) => onChange({ ...draft, q })} />
      <SelectField
        label="审计结果"
        value={draft.outcome}
        onChange={(outcome) => onChange({ ...draft, outcome })}
        options={OUTCOME_OPTIONS}
      />
      <SelectField
        label="审计能力"
        value={draft.capability}
        onChange={(capability) => onChange({ ...draft, capability })}
        options={capabilityOptions}
      />
      <SelectField label="时间范围" value={draft.range} onChange={(range) => onChange({ ...draft, range })} options={RANGE_OPTIONS} />
      <Button type="submit" size="sm" disabled={loading}>
        <RefreshCw className={loading ? 'animate-spin' : ''} />
        查询
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onReset} disabled={loading}>
        重置
      </Button>
      <ExportButtons exporting={exporting} onExport={onExport} />
    </form>
  );
}
