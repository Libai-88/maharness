import type { RiskPolicyHint } from '../../generated/contracts';

const LEVEL_LABELS: Record<RiskPolicyHint['level'], string> = {
  low: '低风险',
  medium: '中风险',
  high: '高风险',
  unknown: '风险未知',
};

const LEVEL_TONE: Record<RiskPolicyHint['level'], string> = {
  low: 'text-muted-foreground',
  medium: 'text-state-attention',
  high: 'text-state-danger',
  unknown: 'text-state-attention',
};

/** 自动化创建/确认前的风险提示：只展示等级、原因与建议验证，不阻断确认。 */
export default function AutomationRiskHint({ hint, pending }: { hint: RiskPolicyHint; pending?: boolean }) {
  if (hint.level === 'low' && !hint.recommendedChecks.length && !hint.requiredChecks.length) return null;
  return (
    <div
      data-testid="automation-risk-hint"
      className="mt-2 rounded-lg border border-border/70 bg-muted/25 px-2.5 py-2 text-[11px] leading-relaxed"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-medium">风险提示</span>
        <span className={LEVEL_TONE[hint.level]}>{LEVEL_LABELS[hint.level]}</span>
        {hint.tags.map((tag) => (
          <span key={tag} className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {tag}
          </span>
        ))}
      </div>
      {hint.reasons.length > 0 && <p className="mt-1 break-words text-muted-foreground">{hint.reasons.join('；')}</p>}
      {hint.recommendedChecks.length > 0 && (
        <p className="mt-1 break-words text-muted-foreground">建议验证：{hint.recommendedChecks.join('、')}</p>
      )}
      {hint.requiredChecks.length > 0 && (
        <p className="mt-1 break-words text-state-attention">启用前确认：{hint.requiredChecks.join('、')}</p>
      )}
      {pending && <p className="mt-1 text-muted-foreground">确认前请核对以上风险；确认后任务才会启用，不会自动放行。</p>}
    </div>
  );
}
