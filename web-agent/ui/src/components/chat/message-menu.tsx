import {
  Copy as IconCopy,
  CornerUpLeft as IconReturn,
  GitBranch as IconBranch,
  PencilLine as IconEdit,
  RefreshCw as IconRefresh,
  Trash2 as IconTrash,
} from 'lucide-react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { toast } from 'sonner';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import type { ChatMessage } from '../../types';
import { useMessageActions } from './message-actions';

interface Props {
  message: ChatMessage;
  children: ReactNode;
  canResend: boolean;
  onResend: (text: string, requestKey?: string, images?: string[]) => void;
  onQuote?: (message: ChatMessage) => void;
  onRemove?: (id: string) => void;
}

function openContextMenuFromKeyboard(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.target !== event.currentTarget) return;
  if (event.key !== 'Enter' && !(event.shiftKey && event.key === 'F10') && event.key !== 'ContextMenu') return;
  event.preventDefault();
  const rect = event.currentTarget.getBoundingClientRect();
  event.currentTarget.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }),
  );
}

function MessageMenuItems({ message, canResend, onResend, onQuote, onRemove }: Omit<Props, 'children'>) {
  const actions = useMessageActions();
  const canBranch = canResend && !!actions.onBranchMessage;
  const canEdit = message.role === 'user' && canResend && !!actions.onEditResend;
  return (
    <ContextMenuContent data-testid="bubble-menu" aria-label="消息操作">
      <ContextMenuGroup>
        <ContextMenuItem
          data-testid="menu-copy"
          onSelect={() => {
            void navigator.clipboard.writeText(message.content).catch(() => toast.error('复制失败，请重试'));
          }}
        >
          <IconCopy />
          复制
        </ContextMenuItem>
        {message.role === 'user' ? (
          canResend && (
            <ContextMenuItem data-testid="menu-resend" onSelect={() => onResend(message.content, undefined, message.images)}>
              <IconRefresh />
              重新发送
            </ContextMenuItem>
          )
        ) : (
          <ContextMenuItem data-testid="menu-quote" onSelect={() => onQuote?.(message)}>
            <IconReturn />
            引用
          </ContextMenuItem>
        )}
        {canBranch && (
          <ContextMenuItem data-testid="menu-branch" onSelect={() => actions.onBranchMessage?.(message)}>
            <IconBranch />
            从此消息分支
          </ContextMenuItem>
        )}
        {canEdit && (
          <ContextMenuItem data-testid="menu-edit-resend" onSelect={() => actions.onEditResend?.(message)}>
            <IconEdit />
            编辑并重发
          </ContextMenuItem>
        )}
      </ContextMenuGroup>
      <ContextMenuSeparator />
      <ContextMenuGroup>
        <ContextMenuItem
          variant="destructive"
          data-testid="menu-remove"
          title="仅从当前视图移除（服务端记录保留）"
          onSelect={() => onRemove?.(message.id)}
        >
          <IconTrash size={13} />
          删除
        </ContextMenuItem>
      </ContextMenuGroup>
    </ContextMenuContent>
  );
}

export function MessageMenu({ message, children, canResend, onResend, onQuote, onRemove }: Props) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild data-slot="bubble-content" className="select-text" onKeyDown={openContextMenuFromKeyboard}>
        {children}
      </ContextMenuTrigger>
      <MessageMenuItems message={message} canResend={canResend} onResend={onResend} onQuote={onQuote} onRemove={onRemove} />
    </ContextMenu>
  );
}
