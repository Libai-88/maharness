import React from 'react';
import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { MotionProvider } from './motion/MotionProvider';
import './index.css';

// P0 验收台：只在 dev + ?view=ui-lab 时加载，不进生产首屏。
// 用 `DEV ? lazy(...) : null` 让生产构建把动态 import 整段摇掉，而不是只把条件置 false。
const ViewLab = import.meta.env.DEV ? lazy(() => import('./genui/lab')) : null;
const isViewLab = Boolean(ViewLab) && new URLSearchParams(location.search).get('view') === 'ui-lab';

// 首帧主题/品牌预置（与 index.html 内联脚本一致，双保险防闪烁）
try {
  const saved = localStorage.getItem('maharness-theme');
  const theme =
    saved === 'dark' || saved === 'light'
      ? saved
      : typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
  document.documentElement.dataset.theme = theme;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  const brand = localStorage.getItem('maharness-brand');
  if (brand) document.documentElement.dataset.brand = brand;
} catch {
  /* 忽略 */
}

// Toaster 在 App 内挂载（theme 随主题切换，不再硬编码 dark）
const root = document.getElementById('root');
if (!root) throw new Error('ROOT_ELEMENT_MISSING');
createRoot(root).render(
  <React.StrictMode>
    <MotionProvider>
      {isViewLab && ViewLab ? (
        <Suspense fallback={null}>
          <ViewLab />
        </Suspense>
      ) : (
        <AppErrorBoundary>
          <App />
        </AppErrorBoundary>
      )}
    </MotionProvider>
  </React.StrictMode>,
);
