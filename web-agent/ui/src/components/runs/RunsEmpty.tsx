import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';

export default function RunsEmpty() {
  return (
    <div className="runs-empty" data-testid="runs-empty">
      <div className="runs-empty-lines" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <Empty className="runs-empty-card">
        <EmptyHeader>
          <EmptyTitle>暂无任务</EmptyTitle>
          <EmptyDescription>会话发起的任务、子任务与运行结果将保存在这里。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}
