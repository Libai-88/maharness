import { createContext, useContext } from 'react';
import type { ChatMessage } from '../../types';

export interface MessageActionHandlers {
  /** 从这条消息创建分支会话（包含该消息）。 */
  onBranchMessage?: (message: ChatMessage) => void;
  /** 打开“编辑并重发”弹窗（仅用户消息）。 */
  onEditResend?: (message: ChatMessage) => void;
}

export const MessageActionsContext = createContext<MessageActionHandlers>({});

export function useMessageActions(): MessageActionHandlers {
  return useContext(MessageActionsContext);
}
