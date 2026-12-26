/**
 * ui/src/components/sidebar-tabs.tsx —— 侧栏内置标签定义
 *
 * 从 Sidebar 拆出：AppView 只依赖 MainTab 类型，标签数组不需要跟着 Sidebar 主文件走。
 */
import { BriefcaseBusiness, CalendarClock, Folder, GitBranch, MessageCircle } from 'lucide-react';

export type MainTab = string;

export interface TabDef {
  key: string;
  label: string;
  icon: React.ReactNode;
}

export const BUILTIN_TABS: TabDef[] = [
  { key: 'chat', label: '会话', icon: <MessageCircle /> },
  { key: 'files', label: '文件', icon: <Folder /> },
  { key: 'coding', label: '编码会话', icon: <GitBranch /> },
  { key: 'workbench', label: '工作台', icon: <BriefcaseBusiness /> },
  { key: 'automations', label: '自动化', icon: <CalendarClock /> },
];
