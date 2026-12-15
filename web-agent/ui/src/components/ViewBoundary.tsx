import type { ReactNode } from 'react';
import { Suspense } from 'react';
import { AppErrorBoundary } from './AppErrorBoundary';

interface Props {
  children: ReactNode;
  fallback: ReactNode;
  activeTab: string;
  settingsOpen: boolean;
  onBack: () => void;
}

/** 懒加载页面的双层兜底：Suspense 管加载中，错误边界管加载失败/渲染失败。 */
export function ViewBoundary({ children, fallback, activeTab, settingsOpen, onBack }: Props) {
  return (
    <AppErrorBoundary scope="view" resetKey={settingsOpen ? 'settings' : activeTab} onBack={onBack}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </AppErrorBoundary>
  );
}
