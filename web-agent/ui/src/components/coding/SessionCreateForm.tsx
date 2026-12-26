import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { codingApi } from '../../coding-api';
import type { CodingSessionWire } from '../../generated/contracts';
import type { WorkspaceInfo } from '../../workspace-types';
import { errorText } from './coding-format';

interface Props {
  workspaces: WorkspaceInfo[];
  currentChatSessionId?: string | null;
  onCreated: (session: CodingSessionWire) => void;
}

interface FieldsProps {
  workspaces: WorkspaceInfo[];
  chosen: string;
  title: string;
  baseBranch: string;
  onWorkspace: (value: string) => void;
  onTitle: (value: string) => void;
  onBaseBranch: (value: string) => void;
}

function CreateFormFields({ workspaces, chosen, title, baseBranch, onWorkspace, onTitle, onBaseBranch }: FieldsProps) {
  const fieldClass =
    'h-9 w-full rounded-lg border border-border bg-background px-2.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40';
  return (
    <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.7fr)] md:items-end">
      <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-muted-foreground">
        工作区（必须是 Git 仓库根目录）
        <select aria-label="工作区" value={chosen} onChange={(event) => onWorkspace(event.target.value)} className={fieldClass}>
          {!workspaces.length && <option value="">还没有登记工作区</option>}
          {workspaces.map((workspace) => (
            <option key={workspace.id} value={workspace.id}>
              {workspace.name || workspace.path} — {workspace.path}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-muted-foreground">
        标题（可选）
        <input
          aria-label="会话标题"
          value={title}
          onChange={(event) => onTitle(event.target.value)}
          placeholder="例如：修复登录重定向"
          className={fieldClass}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-muted-foreground">
        基准分支（可选）
        <input
          aria-label="基准分支"
          value={baseBranch}
          onChange={(event) => onBaseBranch(event.target.value)}
          placeholder="默认当前分支"
          className={`${fieldClass} font-mono placeholder:font-sans`}
        />
      </label>
    </div>
  );
}

function CreateFormHeader({ currentChatSessionId }: { currentChatSessionId?: string | null }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">本地编码工作区</p>
        <p className="mt-1 text-xs text-muted-foreground">
          每个会话在 maharness 数据目录下创建独立 linked worktree，不改动主工作区分支；push / PR / 删除分支都要逐次审批。
        </p>
      </div>
      {currentChatSessionId && <span className="text-[11px] text-muted-foreground">将关联当前聊天会话</span>}
    </div>
  );
}

export default function SessionCreateForm({ workspaces, currentChatSessionId, onCreated }: Props) {
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosen = workspaceId || workspaces[0]?.id || '';

  const submit = async () => {
    if (!chosen) {
      setError('请先登记一个本地工作区');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = await codingApi.createSession({
        workspaceId: chosen,
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(baseBranch.trim() ? { baseBranch: baseBranch.trim() } : {}),
        ...(currentChatSessionId ? { sessionId: currentChatSessionId } : {}),
      });
      setTitle('');
      setBaseBranch('');
      onCreated(response.session);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)] md:px-5"
      data-testid="coding-create-form"
    >
      <CreateFormHeader currentChatSessionId={currentChatSessionId} />
      <CreateFormFields
        workspaces={workspaces}
        chosen={chosen}
        title={title}
        baseBranch={baseBranch}
        onWorkspace={setWorkspaceId}
        onTitle={setTitle}
        onBaseBranch={setBaseBranch}
      />
      <div className="mt-3 flex items-center justify-end gap-2">
        <Button type="button" size="sm" className="h-9" disabled={busy || !workspaces.length} onClick={() => void submit()}>
          {busy ? <Spinner data-icon="inline-start" /> : <Plus data-icon="inline-start" />}
          新建编码会话
        </Button>
      </div>
      {error && <p className="mt-2 text-right text-xs text-destructive">{error}</p>}
    </section>
  );
}
