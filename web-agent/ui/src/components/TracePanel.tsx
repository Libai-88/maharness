/** 会话右侧「运行轨迹」面板，实现在 `./trace/`（「走纸带」定制，2026-12-18） */
import { Suspense, lazy, type ComponentProps } from 'react';
import { Spinner } from '@/components/ui/spinner';

const TracePanel = lazy(() => import('./trace/TracePanel'));

export default function TracePanelLazy(props: ComponentProps<typeof TracePanel>) {
  return (
    <Suspense
      fallback={
        <div className="flex flex-1 items-center justify-center p-4">
          <Spinner />
        </div>
      }
    >
      <TracePanel {...props} />
    </Suspense>
  );
}
