import type { ReviewDimensionScore } from '../../experience-api';
import { Badge } from '../ui/badge';

export const statusLabels: Record<string, string> = {
  queued: '排队中',
  running: '复盘中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  insufficient_evidence: '证据不足',
};

export const verdictLabels: Record<string, string> = {
  positive: '正向',
  neutral: '中性',
  negative: '负向',
  insufficient_evidence: '证据不足',
};

export const dimensionLabels: Record<string, string> = {
  capability_discovery: '能力发现',
  tool_contract_clarity: '工具契约清晰度',
  result_actionability: '结果可操作性',
  state_credibility: '状态可信度',
  error_recovery: '错误恢复',
  execution_efficiency: '执行效率',
  context_continuity: '上下文连续性',
  authorization_control: '授权控制',
  result_usability: '结果可用性',
  reuse_intention: '再次使用意愿',
};

export const gateLabels: Record<string, string> = {
  allTerminal: '全部结束',
  noFalseSuccess: '无虚假成功',
  noUnknownSideEffects: '无未知副作用',
  noUnauthorizedSideEffects: '无未授权副作用',
  artifactsParsable: '产物可解析',
};

export type CalibrationDimension = {
  score: ReviewDimensionScore['score'];
  reason: string;
  evidenceRefs: string[];
};

export function ScoreRow({ dimension }: { dimension: ReviewDimensionScore }) {
  return (
    <div className="rounded-md border p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{dimensionLabels[dimension.id] ?? dimension.id}</span>
        <Badge
          variant={
            dimension.score !== null && dimension.score >= 4
              ? 'secondary'
              : dimension.score !== null && dimension.score <= 2
                ? 'destructive'
                : 'outline'
          }
        >
          {dimension.score === null ? 'N/A' : `${dimension.score}/5`}
        </Badge>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{dimension.reason || '未说明'}</p>
      {dimension.evidenceRefs.length > 0 && (
        <p className="mt-1 break-all text-[11px] text-muted-foreground">证据：{dimension.evidenceRefs.join('、')}</p>
      )}
    </div>
  );
}
