import { BriefcaseBusiness, CalendarCheck, CheckSquare, Database, FolderKanban, Lightbulb } from 'lucide-react';
import { WorkbenchStore } from './store';

export const english = new URLSearchParams(location.search).get('lang') === 'en';
export const L = (zh: string, en: string): string => (english ? en : zh);
export const store = new WorkbenchStore(english);
export const navigation = [
  { id: 'focus', title: L('今日聚焦', 'Today'), icon: CalendarCheck },
  { id: 'tasks', title: L('任务', 'Tasks'), icon: CheckSquare },
  { id: 'notes', title: L('灵感', 'Notes'), icon: Lightbulb },
  { id: 'projects', title: L('项目', 'Projects'), icon: FolderKanban },
  { id: 'review', title: L('复盘', 'Review'), icon: BriefcaseBusiness },
  { id: 'backup', title: L('数据与备份', 'Data and backups'), icon: Database },
];
export function pageOf(view: string) {
  const page = navigation.find((item) => item.id === view);
  if (!page) throw new Error(`UNKNOWN_VIEW: ${view}`);
  return page;
}
