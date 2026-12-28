// ui/src/components/backup-center/WorkspacePlanRow.tsx —— 单条定时备份计划的状态、执行、启停与删除。
import { Loader2, Play, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { workspaceBackupApi, type WorkspacePlan } from '../../workspace-backup-api';
import { useBackupAction } from './use-workspace-backup';

function usePlanActions(plan: WorkspacePlan, onChanged: () => Promise<void>) {
  const { busy, run } = useBackupAction(onChanged);
  const runNow = () =>
    run('run', async () => {
      const res = await workspaceBackupApi.runPlan(plan.id);
      return `已生成加密归档（${res.files} 文件），清理旧归档 ${res.pruned} 份`;
    });
  const toggle = () =>
    run('toggle', async () => {
      await workspaceBackupApi.savePlan({
        tenantId: plan.tenantId,
        intervalMinutes: plan.intervalMinutes,
        keep: plan.keep,
        enabled: !plan.enabled,
      });
      return plan.enabled ? '已暂停计划' : '已启用计划';
    });
  const remove = () =>
    run('delete', async () => {
      await workspaceBackupApi.deletePlan(plan.id);
      return '已删除备份计划';
    });
  return { busy, runNow, toggle, remove };
}

function PlanButtons({ actions }: { actions: ReturnType<typeof usePlanActions> }) {
  const { busy } = actions;
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button size="sm" variant="outline" disabled={!!busy} onClick={actions.runNow}>
        {busy === 'run' ? <Loader2 className="animate-spin" /> : <Play />}立即执行
      </Button>
      <Button size="sm" variant="outline" disabled={!!busy} onClick={actions.toggle}>
        暂停/启用
      </Button>
      <Button size="sm" variant="outline" disabled={!!busy} onClick={actions.remove}>
        <Trash2 />
        删除
      </Button>
    </div>
  );
}

export default function WorkspacePlanRow({ plan, onChanged }: { plan: WorkspacePlan; onChanged: () => Promise<void> }) {
  const actions = usePlanActions(plan, onChanged);
  return (
    <li className="rounded-lg border border-border/60 p-3 text-xs" data-testid={`workspace-plan-${plan.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-medium">{plan.tenantId}</span> · 每 {plan.intervalMinutes} 分钟 · 保留 {plan.keep} 份 ·{' '}
          <span className={plan.enabled ? 'text-emerald-600' : 'text-muted-foreground'}>{plan.enabled ? '已启用' : '已暂停'}</span>
        </div>
        <PlanButtons actions={actions} />
      </div>
      <div className="mt-1 text-muted-foreground">
        下次执行 {new Date(plan.nextRunAt).toLocaleString('zh-CN')}
        {plan.lastRunAt
          ? ` · 上次 ${plan.lastStatus === 'ok' ? '成功' : '失败'}（${new Date(plan.lastRunAt).toLocaleString('zh-CN')}）`
          : ''}
      </div>
      {plan.lastError ? <div className="mt-1 text-red-600">诊断：{plan.lastError}</div> : null}
    </li>
  );
}
