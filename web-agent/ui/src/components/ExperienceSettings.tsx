import { useEffect, useState } from 'react';
import { Bot, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { experienceApi, type AIUserReview } from '../experience-api';
import {
  FULL_ACCESS_WARNING,
  acceptFullAccessRisk,
  fullAccessRiskAccepted,
  readAgentMode,
  writeAgentMode,
  type AgentMode,
} from '../harness-profile';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldTitle } from './ui/field';

const MODE_LABEL: Record<AgentMode, string> = { minimal: '极简', standard: '标准', full: '完全访问' };

function FullAccessRiskNotice({ ack, onAck }: { ack: boolean; onAck: (value: boolean) => void }) {
  return (
    <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs leading-relaxed">
      <p className="font-medium text-destructive">完全访问（无边界）</p>
      <p className="mt-1 text-muted-foreground">{FULL_ACCESS_WARNING}</p>
      <label className="mt-2 flex items-start gap-2">
        <input type="checkbox" checked={ack} onChange={(event) => onAck(event.target.checked)} className="mt-0.5" />
        <span>我已阅读并承担全部责任，且已备份重要数据。</span>
      </label>
    </div>
  );
}

/** 模式选择只改“下一次新任务”的执行边界，不重写已有运行。 */
function HarnessProfileCard() {
  const [mode, setMode] = useState<AgentMode>(() => readAgentMode());
  const [ack, setAck] = useState(() => fullAccessRiskAccepted());
  const choose = (next: AgentMode) => {
    if (next === 'full' && !ack) return;
    writeAgentMode(next);
    setMode(next);
    toast.success(`新任务将使用${MODE_LABEL[next]}模式`);
  };
  return (
    <Card className="settings-card settings-mode-card">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Agent 模式
          {mode === 'full' && <Badge variant="destructive">高风险</Badge>}
        </CardTitle>
        <CardDescription>只影响之后新建的任务；已有任务保持创建时的模式。</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field>
            <FieldContent>
              <FieldTitle>新会话默认模式</FieldTitle>
              <FieldDescription>极简只给一个 shell；标准保留完整工具与规则；完全访问关闭 harness 层边界。</FieldDescription>
            </FieldContent>
            <div className="flex flex-wrap gap-2">
              {(['minimal', 'standard', 'full'] as AgentMode[]).map((item) => (
                <Button key={item} type="button" variant={item === mode ? 'default' : 'outline'} size="sm" onClick={() => choose(item)}>
                  {MODE_LABEL[item]}
                </Button>
              ))}
            </div>
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>当前模式</FieldTitle>
              <FieldDescription>保存在本机浏览器；换浏览器不会跟随。每个完全访问任务仍会记录确认审计。</FieldDescription>
            </FieldContent>
            <Badge variant={mode === 'full' ? 'destructive' : 'secondary'}>{MODE_LABEL[mode]}</Badge>
          </Field>
          {mode === 'full' && (
            <FullAccessRiskNotice
              ack={ack}
              onAck={(value) => {
                setAck(value);
                acceptFullAccessRisk(value);
              }}
            />
          )}
        </FieldGroup>
      </CardContent>
    </Card>
  );
}

const statusLabels: Record<string, string> = {
  queued: '排队中',
  running: '复盘中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  insufficient_evidence: '证据不足',
};

function ReviewBudgetGrid() {
  return (
    <div className="settings-review-budget grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
      <div>
        <p className="text-xs text-muted-foreground">Rubric</p>
        <p className="mt-1 font-medium">ai-user-review-v1</p>
      </div>
      <div>
        <p className="text-xs text-muted-foreground">快速路径上限</p>
        <p className="mt-1 font-medium">3,800 token</p>
      </div>
      <div>
        <p className="text-xs text-muted-foreground">单 Run 聚焦上限</p>
        <p className="mt-1 font-medium">9,200 token</p>
      </div>
      <div>
        <p className="text-xs text-muted-foreground">多 Run 上限</p>
        <p className="mt-1 font-medium">11,500 token</p>
      </div>
    </div>
  );
}

export default function ExperienceSettings({ onOpenRuns }: { onOpenRuns?: () => void }) {
  const [reviews, setReviews] = useState<AIUserReview[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    void experienceApi
      .list()
      .then((result) => {
        setReviews(Array.isArray(result.reviews) ? result.reviews.slice(0, 20) : []);
        setError('');
      })
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  const costUsd = reviews.reduce((sum, review) => sum + review.budget.costUsd, 0);
  return (
    <>
      <HarnessProfileCard />
      <Card className="settings-card settings-review-card">
        <CardHeader>
          <CardTitle>AI 用户复盘</CardTitle>
          <CardDescription>查看固定评分口径、Token 上限与最近复盘。复盘只由人类在运行诊断或工作台主动触发。</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <ReviewBudgetGrid />
          <p className="text-xs text-muted-foreground">
            超出预算立即终止；独立复核和继续深入分析都由人类额外确认。最近 {reviews.length} 次复盘费用 ${costUsd.toFixed(6)}。
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {reviews.length > 0 && (
            <div className="flex flex-col gap-2">
              {reviews.slice(0, 5).map((review) => (
                <div key={review.id} className="settings-review-row flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
                  <Bot className="size-4 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">
                    {review.originalProviderId} / {review.originalModel} · {review.path === 'fast' ? '快速' : '聚焦'}
                  </span>
                  <Badge variant={review.verdict === 'negative' ? 'destructive' : review.verdict === 'positive' ? 'secondary' : 'outline'}>
                    {statusLabels[review.status] ?? review.status} · {review.verdict}
                  </Badge>
                </div>
              ))}
            </div>
          )}
          <div>
            <Button variant="outline" disabled={!onOpenRuns} onClick={onOpenRuns}>
              <ExternalLink data-icon="inline-end" />
              打开运行记录与复盘
            </Button>
          </div>
        </CardContent>
      </Card>
    </>
  );
}
