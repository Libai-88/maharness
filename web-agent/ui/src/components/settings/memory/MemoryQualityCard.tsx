import { useState } from 'react';
import { FlaskConical, Loader2 } from 'lucide-react';
import type { MemoryBenchmarkReportWire } from '@/generated/contracts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface Props {
  busy: boolean;
  onRun: (mode: 'rule' | 'llm') => Promise<MemoryBenchmarkReportWire | undefined>;
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function MetricCell({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
      <span className="text-base font-semibold tabular-nums">{value}</span>
      <span className="text-[11px] text-muted-foreground">{label}</span>
    </div>
  );
}

function BenchmarkReportView({ report }: { report: MemoryBenchmarkReportWire }) {
  return (
    <div className="flex flex-col gap-3" data-testid="memory-benchmark-report">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant={report.mode === 'llm' ? 'default' : 'secondary'}>{report.mode === 'llm' ? 'LLM 评测' : '规则基线'}</Badge>
        <span>
          {report.cases} 个用例 · 期望 {report.expected} 项 · TP {report.truePositives} / FP {report.falsePositives} / FN{' '}
          {report.falseNegatives}
        </span>
        {report.fallbacks > 0 && <span className="text-amber-700 dark:text-amber-400">规则降级 {report.fallbacks} 例</span>}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <MetricCell value={pct(report.precision)} label="精确率 Precision" />
        <MetricCell value={pct(report.recall)} label="召回率 Recall" />
        <MetricCell value={pct(report.f1)} label="F1" />
        <MetricCell value={pct(report.noiseRejection)} label="噪声拒绝率" />
        <MetricCell value={pct(report.quoteAnchoring)} label="证据原句锚定率" />
      </div>
      {report.failedCases.length === 0 ? (
        <p className="text-xs text-emerald-700 dark:text-emerald-400">全部用例通过：无漏抽、无误抽、噪声与敏感样本均已拒绝。</p>
      ) : (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
          <p className="font-medium text-amber-800 dark:text-amber-300">未通过用例 · {report.failedCases.length} 条</p>
          <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-4 text-muted-foreground">
            {report.failedCases.slice(0, 8).map((item) => (
              <li key={item.caseId}>
                {item.caseId}：命中 {item.matched}/{item.expected}
                {item.unexpected.length > 0 ? ` · 误抽 ${item.unexpected.length} 条` : ''}
                {item.fallback ? ' · 已降级规则' : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 记忆抽取质量评测：固定离线中文/英文/噪声/敏感/注入用例集，输出 P/R/F1、噪声拒绝率与证据锚定率。 */
export default function MemoryQualityCard({ busy, onRun }: Props) {
  const [report, setReport] = useState<MemoryBenchmarkReportWire>();
  const [running, setRunning] = useState<'rule' | 'llm' | null>(null);
  const run = async (mode: 'rule' | 'llm') => {
    setRunning(mode);
    try {
      const next = await onRun(mode);
      if (next) setReport(next);
    } finally {
      setRunning(null);
    }
  };
  const disabled = busy || running !== null;
  return (
    <Card data-testid="memory-quality-card">
      <CardHeader>
        <CardTitle>记忆抽取质量评测</CardTitle>
        <CardDescription>
          使用固定 15 条离线用例（偏好/约束/身份/决策/多事实/英文与会议、提问、敏感、提示注入、临时操作噪声）对比规则与 LLM 抽取效果；LLM
          评测复用当前已配置的对话模型，单条失败按生产语义降级规则并计入回退。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {report && <BenchmarkReportView report={report} />}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void run('rule')}>
            {running === 'rule' ? <Loader2 className="animate-spin" /> : <FlaskConical />}
            运行规则基线
          </Button>
          <Button type="button" size="sm" disabled={disabled} onClick={() => void run('llm')}>
            {running === 'llm' ? <Loader2 className="animate-spin" /> : <FlaskConical />}
            运行 LLM 评测
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
