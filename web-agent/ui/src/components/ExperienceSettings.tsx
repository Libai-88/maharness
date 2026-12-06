import { useEffect, useState } from 'react';
import { Bot, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { experienceApi, type AIUserReview } from '../experience-api';
import { readHarnessProfile, writeHarnessProfile, type HarnessProfile } from '../harness-profile';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldTitle } from './ui/field';
import { Switch } from './ui/switch';

/** Freehand 是实验档：开关只改“下一次新任务”的执行边界，不重写已有运行。 */
function HarnessProfileCard() {
  const [profile, setProfile] = useState<HarnessProfile>(() => readHarnessProfile());
  const freehand = profile === 'freehand';
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          实验模式
          <Badge variant="secondary">实验</Badge>
        </CardTitle>
        <CardDescription>只影响之后新建的任务；已有任务保持创建时的档位。</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>Freehand（自由执行）</FieldTitle>
              <FieldDescription>
                新任务最大 200 轮，只启用 PowerShell 工具，跳过人设、用户规则、任务插件和历史归档；审批、沙箱、断点与多 Provider 仍保留。
              </FieldDescription>
            </FieldContent>
            <Switch
              checked={freehand}
              onCheckedChange={(value) => {
                const next: HarnessProfile = value ? 'freehand' : 'guided';
                writeHarnessProfile(next);
                setProfile(next);
                toast.success(next === 'freehand' ? '新任务将使用 Freehand' : '新任务恢复 Guided');
              }}
              aria-label="Freehand 实验模式"
            />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>当前档位</FieldTitle>
              <FieldDescription>保存在本机浏览器，换浏览器不会跟随。</FieldDescription>
            </FieldContent>
            <Badge variant={freehand ? 'default' : 'secondary'}>{freehand ? 'Freehand' : 'Guided'}</Badge>
          </Field>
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
    <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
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
      <Card>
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
                <div key={review.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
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
