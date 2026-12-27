import { useState } from 'react';
import { GitMerge, GitPullRequest, KeyRound, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cardsApi } from '../../cards-api';
import { codingApi, type CodingActionInput } from '../../coding-api';
import type { CodingActionWire, CodingDiffWire, CodingSessionWire } from '../../generated/contracts';
import { conflictFilesOf, errorText } from './coding-format';
import CodingMergeConflict from './CodingMergeConflict';
import CodingPrStatusPanel from './CodingPrStatusPanel';

interface Props {
  session: CodingSessionWire;
  diff: CodingDiffWire | null;
  hasRunningRound: boolean;
  onChanged: () => void;
}

interface FormProps {
  action: CodingActionWire;
  session: CodingSessionWire;
  onRequested: () => void;
  onClose: () => void;
}

const ACTION_TITLES: Record<CodingActionWire, string> = {
  push: '推送分支',
  pr: '创建 Pull Request',
  delete_branch: '删除编码分支',
  merge: '合并回基准分支',
};

const FIELD_CLASS =
  'h-8 rounded-lg border border-border bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40';

function RemoteFields({
  remote,
  tokenRef,
  onRemote,
  onTokenRef,
}: {
  remote: string;
  tokenRef: string;
  onRemote: (value: string) => void;
  onTokenRef: (value: string) => void;
}) {
  return (
    <div className="mt-2 grid gap-2 sm:grid-cols-2">
      <label className="flex flex-col gap-1 text-[10.5px] text-muted-foreground">
        远端名
        <input aria-label="远端名" value={remote} onChange={(event) => onRemote(event.target.value)} className={FIELD_CLASS} />
      </label>
      <label className="flex flex-col gap-1 text-[10.5px] text-muted-foreground">
        密钥引用（本机 Vault）
        <input aria-label="密钥引用" value={tokenRef} onChange={(event) => onTokenRef(event.target.value)} className={FIELD_CLASS} />
      </label>
    </div>
  );
}

function MergeFields({ baseBranch, onBaseBranch }: { baseBranch: string; onBaseBranch: (value: string) => void }) {
  return (
    <>
      <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,0.7fr)]">
        <label className="flex flex-col gap-1 text-[10.5px] text-muted-foreground">
          目标基准分支
          <input
            aria-label="合并基准分支"
            value={baseBranch}
            onChange={(event) => onBaseBranch(event.target.value)}
            className={FIELD_CLASS}
          />
        </label>
      </div>
      <p className="mt-1.5 text-[10.5px] normal-case text-muted-foreground">
        主工作区必须已切换到该分支且没有未提交变更；发起前会做无副作用冲突预检并列出冲突文件，执行时冲突会自动中止并回滚，不触碰会话
        worktree。
      </p>
    </>
  );
}

interface PrFieldsProps {
  title: string;
  baseBranch: string;
  body: string;
  onTitle: (value: string) => void;
  onBaseBranch: (value: string) => void;
  onBody: (value: string) => void;
}

function PrFields({ title, baseBranch, body, onTitle, onBaseBranch, onBody }: PrFieldsProps) {
  return (
    <>
      <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)]">
        <label className="flex flex-col gap-1 text-[10.5px] text-muted-foreground">
          PR 标题
          <input
            aria-label="PR 标题"
            value={title}
            onChange={(event) => onTitle(event.target.value)}
            className={`${FIELD_CLASS} font-sans`}
          />
        </label>
        <label className="flex flex-col gap-1 text-[10.5px] text-muted-foreground">
          合入基准分支
          <input
            aria-label="合入基准分支"
            value={baseBranch}
            onChange={(event) => onBaseBranch(event.target.value)}
            className={FIELD_CLASS}
          />
        </label>
      </div>
      <label className="mt-2 flex flex-col gap-1 text-[10.5px] text-muted-foreground">
        PR 说明（可选）
        <textarea
          aria-label="PR 说明"
          value={body}
          onChange={(event) => onBody(event.target.value)}
          rows={2}
          className="w-full resize-y rounded-lg border border-border bg-background px-2 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        />
      </label>
    </>
  );
}

function RequestButtons({ busy, onClose, onSubmit }: { busy: boolean; onClose: () => void; onSubmit: () => void }) {
  return (
    <div className="mt-2.5 flex justify-end gap-1.5">
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>
        取消
      </Button>
      <Button type="button" size="sm" disabled={busy} onClick={onSubmit}>
        {busy && <Spinner data-icon="inline-start" />}
        生成审批卡
      </Button>
    </div>
  );
}

function ActionRequestForm({ action, session, onRequested, onClose }: FormProps) {
  const [remote, setRemote] = useState('origin');
  const [tokenRef, setTokenRef] = useState('github.token');
  const [baseBranch, setBaseBranch] = useState(session.baseBranch ?? 'main');
  const [title, setTitle] = useState(`maharness: ${session.title}`);
  const [body, setBody] = useState('');
  const [deleteRemote, setDeleteRemote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflicts, setConflicts] = useState<string[]>([]);

  const submit = async () => {
    setBusy(true);
    setError('');
    setConflicts([]);
    const input: CodingActionInput = {
      ...(action !== 'merge' && remote.trim() ? { remote: remote.trim() } : {}),
      ...(action !== 'merge' && tokenRef.trim() ? { tokenRef: tokenRef.trim() } : {}),
      ...(action === 'pr' ? { title: title.trim(), body: body.trim() } : {}),
      ...(action === 'merge' || action === 'pr' ? { baseBranch: baseBranch.trim() } : {}),
      ...(action === 'delete_branch' ? { deleteRemote } : {}),
    };
    try {
      await codingApi.requestAction(session.id, action, input);
      onRequested();
    } catch (reason) {
      setError(errorText(reason));
      setConflicts(conflictFilesOf(reason));
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 rounded-xl border border-border/75 bg-background/45 p-3" data-testid={`coding-action-form-${action}`}>
      <p className="text-[11px] font-medium">发起动作：{ACTION_TITLES[action]}（先审批，再执行）</p>
      {action !== 'merge' && <RemoteFields remote={remote} tokenRef={tokenRef} onRemote={setRemote} onTokenRef={setTokenRef} />}
      {action === 'merge' && <MergeFields baseBranch={baseBranch} onBaseBranch={setBaseBranch} />}
      {action === 'pr' && (
        <PrFields title={title} baseBranch={baseBranch} body={body} onTitle={setTitle} onBaseBranch={setBaseBranch} onBody={setBody} />
      )}
      {action === 'delete_branch' && (
        <label className="mt-2 flex items-center gap-2 text-[11px] text-muted-foreground">
          <input type="checkbox" checked={deleteRemote} onChange={(event) => setDeleteRemote(event.target.checked)} />
          同时删除远端同名分支（需要密钥）
        </label>
      )}
      {conflicts.length > 0 && <CodingMergeConflict conflicts={conflicts} busy={busy} onRetry={() => void submit()} />}
      {error && !conflicts.length && <p className="mt-2 text-[11px] text-destructive">{error}</p>}
      <RequestButtons busy={busy} onClose={onClose} onSubmit={() => void submit()} />
    </div>
  );
}

function ActionToolbar({
  disabledChange,
  disabledDelete,
  onPick,
}: {
  disabledChange: boolean;
  disabledDelete: boolean;
  onPick: (action: CodingActionWire) => void;
}) {
  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      <Button type="button" variant="outline" size="sm" disabled={disabledChange} onClick={() => onPick('push')}>
        <Upload data-icon="inline-start" />
        推送分支
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={disabledChange} onClick={() => onPick('pr')}>
        <GitPullRequest data-icon="inline-start" />
        创建 PR
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={disabledChange} onClick={() => onPick('merge')}>
        <GitMerge data-icon="inline-start" />
        合并回基准分支
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={disabledDelete} onClick={() => onPick('delete_branch')}>
        <Trash2 data-icon="inline-start" />
        删除分支
      </Button>
    </div>
  );
}

function ActionsHeader({ active, onToken }: { active: boolean; onToken: () => void }) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold">外发 / 合并动作审批</p>
        <Button type="button" variant="outline" size="sm" disabled={!active} onClick={onToken}>
          <KeyRound data-icon="inline-start" />
          登记 GitHub Token
        </Button>
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">
        审批卡会绑定当前 headSha 与变更摘要（digest）；批准后若代码又发生变化，执行前会复验并拒绝过期审批。
      </p>
    </>
  );
}

export default function CodingActionsSection({ session, diff, hasRunningRound, onChanged }: Props) {
  const [action, setAction] = useState<CodingActionWire | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const active = session.status === 'active';
  const hasChanges = !!diff && diff.headSha !== diff.baseSha;
  const dirty = (diff?.dirtyFiles ?? 0) > 0;
  const blockChangeActions = !active || !hasChanges || dirty || hasRunningRound;

  const requestToken = async () => {
    setError('');
    setMessage('');
    try {
      await cardsApi.requestSecret({
        title: 'GitHub 访问令牌',
        description: '用于 git push 与创建 Pull Request；只保存到本机加密保管库，不会进入聊天记录。',
        secretRef: 'github.token',
        codingSessionId: session.id,
      });
      setMessage('已生成密钥登记卡片，请在下方填写并安全保存。');
      onChanged();
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  return (
    <section className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)]" data-testid="coding-actions">
      <ActionsHeader active={active} onToken={() => void requestToken()} />
      <ActionToolbar disabledChange={blockChangeActions} disabledDelete={!active || dirty || hasRunningRound} onPick={setAction} />
      {!hasChanges && active && (
        <p className="mt-2 text-[10.5px] text-muted-foreground">当前还没有轮次提交；push / PR / merge 需要至少一次已完成轮次。</p>
      )}
      {hasRunningRound && <p className="mt-2 text-[10.5px] text-muted-foreground">有进行中的轮次，先提交或放弃后再发起动作。</p>}
      {action && (
        <ActionRequestForm
          key={action}
          action={action}
          session={session}
          onClose={() => setAction(null)}
          onRequested={() => {
            setAction(null);
            setMessage('已生成审批卡，请在下方审批。');
            onChanged();
          }}
        />
      )}
      <CodingPrStatusPanel session={session} onChanged={onChanged} />
      {message && <p className="mt-2 text-[11px] text-emerald-600">{message}</p>}
      {error && <p className="mt-2 text-[11px] text-destructive">{error}</p>}
    </section>
  );
}
