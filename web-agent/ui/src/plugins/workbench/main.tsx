import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from '@/components/ui/sonner';
import { initializePluginTheme } from '../theme';
import Workbench from './Workbench';
import '@/index.css';
import './workbench-theme.css';

initializePluginTheme();
document.documentElement.lang = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'zh-CN';
const root = document.getElementById('root');
if (!root) throw new Error('ROOT_ELEMENT_MISSING');
createRoot(root).render(
  <StrictMode>
    <Workbench />
    <Toaster />
  </StrictMode>,
);
