// ui/src/components/chat/UserMessageFooter.tsx —— 用户消息底部操作栏：版本切换 < n/m > + 重试。
import { ChevronLeft, ChevronRight, RefreshCw as IconRefresh } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { MessageFooter } from '@/components/ui/message';
import type { SessionBranchVersionGroup } from '../../generated/contracts';
import type { ChatMessage } from '../../types';
import { useMessageActions, type BranchVersionSwitchApi } from './message-actions';

interface Props {
  message: ChatMessage;
  canResend: boolean;
  onResend: (text: string, requestKey?: string, images?: string[]) => void;
}

const FOOTER_CLS =
  'justify-end gap-1.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover/message:opacity-100 sm:group-focus-within/message:opacity-100 motion-reduce:transition-none';

function VersionNav({ group, versionSwitch }: { group: SessionBranchVersionGroup; versionSwitch: BranchVersionSwitchApi }) {
  const [switching, setSwitching] = useState(false);
  const idx = Math.max(
    0,
    group.options.findIndex((o) => o.isCurrent),
  );
  const go = (delta: number) => {
    const next = group.options[idx + delta];
    if (!next || switching) return;
    setSwitching(true);
    versionSwitch
      .switchTo(next.sessionId)
      .catch((err) => toast.error(`切换版本失败：${err instanceof Error ? err.message : String(err)}`))
      .finally(() => setSwitching(false));
  };
  return (
    <span className="mr-auto inline-flex items-center gap-0.5 text-[11px] text-muted-foreground" data-testid="branch-version-nav">
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="上一个消息版本"
        title={group.options[idx - 1] ? `切换到：${group.options[idx - 1].title}` : '已是首个版本'}
        disabled={idx <= 0 || switching}
        onClick={() => go(-1)}
        data-testid="branch-version-prev"
      >
        <ChevronLeft size={12} />
      </Button>
      <span className="min-w-8 text-center font-mono text-[10.5px]" title={group.options[idx]?.preview}>
        {idx + 1}/{group.options.length}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="下一个消息版本"
        title={group.options[idx + 1] ? `切换到：${group.options[idx + 1].title}` : '已是最后版本'}
        disabled={idx >= group.options.length - 1 || switching}
        onClick={() => go(1)}
        data-testid="branch-version-next"
      >
        <ChevronRight size={12} />
      </Button>
    </span>
  );
}

export function UserMessageFooter({ message, canResend, onResend }: Props) {
  const { versionSwitch } = useMessageActions();
  const group = versionSwitch?.byMessageId.get(message.id);
  if (!canResend && !group) return null;
  return (
    <MessageFooter className={FOOTER_CLS}>
      {group && versionSwitch && <VersionNav group={group} versionSwitch={versionSwitch} />}
      {canResend && (
        <Button
          variant="ghost"
          size="icon-xs"
          title="重试这条消息"
          aria-label="重试这条消息"
          onClick={() => onResend(message.content, undefined, message.images)}
        >
          <IconRefresh size={12} />
        </Button>
      )}
    </MessageFooter>
  );
}
