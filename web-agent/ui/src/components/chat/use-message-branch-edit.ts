import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { requestSessionBranch } from '../../session-branch-events';
import type { ChatMessage } from '../../types';
import { useBranchVersionSwitch } from './use-branch-version-switch';

/** ChatView 的消息级分支/编辑重发桥接：集中放在独立 hook 中，避免主组件继续膨胀。 */
export function useMessageBranchEdit(sessionKey: string | null | undefined, streaming: boolean) {
  const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(null);
  const versionSwitch = useBranchVersionSwitch(sessionKey);

  const branchMessage = useCallback(
    (message: ChatMessage) => {
      if (!sessionKey || streaming) return;
      void requestSessionBranch({ sessionId: sessionKey, messageId: message.id, boundary: 'through' })
        .then(() => toast.success('已创建分支会话'))
        .catch((error) => toast.error(`创建分支失败：${error instanceof Error ? error.message : String(error)}`));
    },
    [sessionKey, streaming],
  );

  const editMessage = useCallback(
    (message: ChatMessage) => {
      if (!streaming) setEditingMessage(message);
    },
    [streaming],
  );

  const messageActions = useMemo(
    () => ({ onBranchMessage: branchMessage, onEditResend: editMessage, versionSwitch }),
    [branchMessage, editMessage, versionSwitch],
  );

  const submitEdit = useCallback(
    async (text: string) => {
      if (!sessionKey || !editingMessage) throw new Error('当前没有可编辑的消息');
      await requestSessionBranch({
        sessionId: sessionKey,
        messageId: editingMessage.id,
        boundary: 'before',
        draft: { text, images: editingMessage.images },
      });
      toast.success('已创建编辑分支，正在发送修改后的消息');
    },
    [sessionKey, editingMessage],
  );

  const clearEditing = useCallback(() => setEditingMessage(null), []);

  return { editingMessage, clearEditing, messageActions, submitEdit };
}
