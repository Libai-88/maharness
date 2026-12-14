import { runLabels } from '../../run-api';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import type { Attempt } from './types';

export default function AttemptCard({
  attempt,
  revision,
  busy,
  onResume,
  onNewAttempt,
  onCancel,
}: {
  attempt: Attempt;
  revision: number;
  busy: boolean;
  onResume: () => void;
  onNewAttempt: () => void;
  onCancel: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>执行版本 {attempt.itemRevision}</CardTitle>
        <CardDescription>
          {attempt.run ? runLabels[attempt.run.status] : '运行记录不可用'}
          {attempt.itemRevision !== revision ? ' · 事项已更新' : ''}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <p className="whitespace-pre-wrap text-sm">{attempt.run?.error ?? attempt.run?.answer}</p>
      </CardContent>
      <CardFooter className="flex-wrap gap-2">
        {attempt.run?.status === 'interrupted' && (
          <>
            <Button disabled={busy} onClick={onResume}>
              继续任务
            </Button>
            <Button variant="outline" disabled={busy} onClick={onNewAttempt}>
              另起执行
            </Button>
          </>
        )}
        {attempt.run && ['queued', 'running', 'waiting_approval'].includes(attempt.run.status) && (
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            停止
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
