/**
 * RailTools.tsx —— 目录脊的工具带
 *
 * 搜索框（索引行）、工作区选择、新会话与批量管理压成两行：
 * 原来三行控件占掉的垂直空间还给会话列表，900 高能多看约两条。
 */
import { ListChecks, Plus, X } from 'lucide-react';
import type { ReactNode } from 'react';

export default function RailTools({
  search,
  project,
  managing,
  onCreate,
  onToggleManage,
}: {
  search: ReactNode;
  project?: ReactNode;
  managing: boolean;
  onCreate: () => void;
  onToggleManage: () => void;
}) {
  const manageLabel = managing ? '退出批量管理' : '批量管理会话';
  return (
    <div className="ms-tools">
      {search}
      {project ? <div className="ms-tools-project">{project}</div> : null}
      <div className="ms-tools-actions">
        <button type="button" className="ms-new" disabled={managing} onClick={onCreate}>
          <Plus size={14} aria-hidden="true" />
          新会话
        </button>
        <button type="button" className="ms-manage" title={manageLabel} aria-label={manageLabel} onClick={onToggleManage}>
          {managing ? <X size={15} aria-hidden="true" /> : <ListChecks size={15} aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}
