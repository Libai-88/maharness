import { createContext, useContext } from 'react';
import type { SessionBranchVersionGroup } from '../../generated/contracts';
import type { ChatMessage } from '../../types';

export interface BranchVersionSwitchApi {
  byMessageId: Map<string, SessionBranchVersionGroup>;
  switchTo: (sessionId: string) => Promise<void>;
}

export interface MessageActionHandlers {
  /** 从这条消息创建分支会话（包含该消息）。 */
  onBranchMessage?: (message: ChatMessage) => void;
  /** 打开“编辑并重发”弹窗（仅用户消息）。 */
  onEditResend?: (message: ChatMessage) => void;
  /** 同位用户消息的分支版本切换（对标 ChatGPT < 1/n > 版本导航）。 */
  versionSwitch?: BranchVersionSwitchApi;
}

export const MessageActionsContext = createContext<MessageActionHandlers>({});

export function useMessageActions(): MessageActionHandlers {
  return useContext(MessageActionsContext);
}
