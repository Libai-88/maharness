import { AlertTriangle, CheckCircle2, KeyRound, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { DependencyIssue, GateDecision, RiskFinding, RiskSeverity, SkillRiskReport } from '../../skill-security-api';

const SEVERITY_META: Record<RiskSeverity | 'none', { label: string; className: string }> = {
  critical: { label: '严重', className: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400' },
  high: { label: '高危', className: 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-400' },
  medium: { label: '中危', className: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400' },
  low: { label: '低危', className: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400' },
  info: { label: '提示', className: 'border-border bg-muted text-muted-foreground' },
  none: { label: '无风险', className: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' },
};

const SIGNATURE_LABEL: Record<string, { text: string; trusted: boolean; bad: boolean }> = {
  'verified-trusted': { text: '签名可信', trusted: true, bad: false },
  'verified-untrusted': { text: '签名有效（发布者未加入信任库）', trusted: false, bad: false },
  unsigned: { text: '未签名', trusted: false, bad: false },
  invalid: { text: '签名无效或文件已被篡改', trusted: false, bad: true },
};

export function SeverityBadge({ severity }: { severity: RiskSeverity | 'none' }) {
  const meta = SEVERITY_META[severity] ?? SEVERITY_META.info;
  return (
    <Badge variant="outline" className={meta.className}>
      {meta.label}
    </Badge>
  );
}

function SummaryHeader({ report }: { report: SkillRiskReport }) {
  const sig = SIGNATURE_LABEL[report.signature?.status] ?? SIGNATURE_LABEL.unsigned;
  const scoreColor = report.score >= 80 ? 'text-red-600' : report.score >= 40 ? 'text-amber-600' : 'text-emerald-600';
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <SeverityBadge severity={report.maxSeverity} />
        <span className="font-medium text-sm">{report.skillName || '未命名技能'}</span>
        <span className="text-muted-foreground text-xs">
          扫描 {report.scannedFiles} 个文件 · 签名：{sig.text}
        </span>
      </div>
      <div className={`font-semibold text-lg tabular-nums ${scoreColor}`}>
        {report.score}
        <span className="ml-1 font-normal text-muted-foreground text-xs">/ 100 风险分</span>
      </div>
    </div>
  );
}

function SignatureBanner({ report }: { report: SkillRiskReport }) {
  const sig = SIGNATURE_LABEL[report.signature?.status] ?? SIGNATURE_LABEL.unsigned;
  if (sig.bad) {
    return (
      <p className="flex items-start gap-2 rounded-md bg-red-500/10 px-3 py-2 text-red-700 text-xs dark:text-red-400">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" />
        检测到签名不匹配：目录内容与签名生成时不一致，请勿安装，建议重新获取签名版本。
      </p>
    );
  }
  if (!sig.trusted) return null;
  return (
    <p className="flex items-center gap-2 rounded-md bg-emerald-500/10 px-3 py-2 text-emerald-700 text-xs dark:text-emerald-400">
      <ShieldCheck className="size-4 shrink-0" />
      已由受信发布者签名验证通过（treeHash: {report.treeHash.slice(0, 12)}…）
    </p>
  );
}

function DecisionReasons({ reasons }: { reasons: string[] }) {
  if (!reasons.length) return null;
  return (
    <ul className="flex flex-col gap-1 rounded-md border border-dashed px-3 py-2 text-xs">
      {reasons.map((r) => (
        <li key={r} className="flex items-start gap-1.5">
          <KeyRound className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          {r}
        </li>
      ))}
    </ul>
  );
}

function FindingItem({ f }: { f: RiskFinding }) {
  return (
    <li className="flex flex-col gap-1.5 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-medium text-sm">
          <SeverityBadge severity={f.severity} />
          {f.title}
        </span>
        <code className="text-muted-foreground">
          {f.file}:{f.line}
        </code>
      </div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded bg-muted/70 px-2 py-1.5 font-mono text-[11px]">
        {f.evidence}
      </pre>
      <p className="text-muted-foreground">建议：{f.advice}</p>
    </li>
  );
}

function FindingsSection({ findings }: { findings: RiskFinding[] }) {
  return (
    <section aria-label="风险明细" className="flex flex-col gap-2">
      <h4 className="font-medium text-sm">静态扫描发现（{findings.length}）</h4>
      {findings.length === 0 ? (
        <p className="flex items-center gap-2 text-muted-foreground text-xs">
          <CheckCircle2 className="size-4 text-emerald-500" />
          未命中命令注入、外发凭据、提示词注入或危险权限等风险规则。
        </p>
      ) : (
        <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">
          {findings.map((f) => (
            <FindingItem key={`${f.ruleId}-${f.file}-${f.line}`} f={f} />
          ))}
        </ul>
      )}
    </section>
  );
}

function DependencySection({ deps }: { deps: DependencyIssue[] }) {
  if (deps.length === 0) return null;
  return (
    <section aria-label="依赖诊断" className="flex flex-col gap-1.5">
      <h4 className="font-medium text-sm">依赖冲突与环境诊断（{deps.length}）</h4>
      <ul className="divide-y rounded-md border text-xs">
        {deps.map((d) => (
          <li key={`${d.name}-${d.severity}-${d.detail.slice(0, 32)}`} className="flex items-center justify-between gap-2 px-3 py-2">
            <span>
              <span className="mr-2 font-mono font-medium">{d.name}</span>
              <span className="text-muted-foreground">{d.detail}</span>
            </span>
            <SeverityBadge severity={d.severity} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RiskReportView({ report, decision }: { report: SkillRiskReport; decision?: GateDecision }) {
  return (
    <div className="flex flex-col gap-4" data-testid="skill-risk-report">
      <SummaryHeader report={report} />
      <SignatureBanner report={report} />
      <DecisionReasons reasons={decision?.reasons ?? []} />
      <FindingsSection findings={report.findings} />
      <DependencySection deps={report.dependencies} />
      <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
        <AlertTriangle className="size-3.5 shrink-0" />
        提示：静态扫描不执行任何脚本，只读分析文件内容；已安装技能即使被确认放行，也应确保你了解其行为。
      </p>
    </div>
  );
}
