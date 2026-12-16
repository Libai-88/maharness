/**
 * 工作台「项目脉搏」卡片：把阶段、下一步和阻塞项放在同一行视线里。
 * 完整工作台插件未运行时，按钮禁用并说明原因。
 */
import { ArrowRight } from 'lucide-react';
import type { WorkbenchProject } from '../workbench-api';

function projectDot(status: WorkbenchProject['status']): string {
  if (status === 'blocked') return 'bg-state-danger';
  if (status === 'done') return 'bg-muted-foreground/40';
  return 'bg-state-success';
}

export default function WorkbenchProjectsCard({
  projects,
  onOpenWorkbench,
}: {
  projects: WorkbenchProject[];
  onOpenWorkbench?: () => void;
}) {
  return (
    <section
      data-testid="workbench-projects"
      className="rounded-[20px] border border-border/70 bg-card px-5 py-4 shadow-[var(--shadow-2xs)]"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">项目脉搏</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {onOpenWorkbench ? '正在推进的事，和它们卡在哪里。' : '完整工作台插件未运行'}
          </p>
        </div>
        {onOpenWorkbench && (
          <button
            type="button"
            onClick={onOpenWorkbench}
            aria-label="打开完整工作台"
            className="inline-flex items-center gap-1 text-[11px] font-medium text-foreground/65 underline-offset-4 transition-colors duration-[var(--motion-fast)] hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            全部
            <ArrowRight className="size-3" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="mt-3 flex flex-col gap-2.5">
        {projects.slice(0, 3).map((project) => (
          <button
            key={project.id}
            type="button"
            disabled={!onOpenWorkbench}
            onClick={onOpenWorkbench}
            className="group block w-full rounded-lg px-1 py-0.5 text-left transition-colors duration-[var(--motion-fast)] hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-default disabled:hover:bg-transparent"
          >
            <div className="flex items-center gap-2">
              <span className={`size-1.5 shrink-0 rounded-full ${projectDot(project.status)}`} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{project.name}</span>
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">{project.stage}</span>
            </div>
            <p className="mt-1 line-clamp-1 pl-3.5 text-xs text-muted-foreground">下一步：{project.next || '待补充'}</p>
            {project.blocker && <p className="mt-0.5 line-clamp-1 pl-3.5 text-xs text-state-danger">卡在：{project.blocker}</p>}
          </button>
        ))}
        {!projects.length && <p className="text-sm text-muted-foreground">暂无项目，可在完整工作台中创建。</p>}
      </div>
    </section>
  );
}
