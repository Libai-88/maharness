import type { CommandInfo } from '../types';

interface CommandMenuKeyContext {
  cmdIdx: number;
  applyCommand: (command: CommandInfo, execute?: boolean) => void;
  setCmdIdx: (updater: (index: number) => number) => void;
  setCmdOpen: (open: boolean) => void;
}

function handleCommandMenuKey(event: React.KeyboardEvent<HTMLTextAreaElement>, items: CommandInfo[], ctx: CommandMenuKeyContext): boolean {
  const { cmdIdx, applyCommand, setCmdIdx, setCmdOpen } = ctx;
  const selected = items[Math.min(cmdIdx, items.length - 1)];
  if (!selected) return false;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    setCmdIdx((index) => (index + 1) % items.length);
    return true;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    setCmdIdx((index) => (index - 1 + items.length) % items.length);
    return true;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    setCmdOpen(false);
    return true;
  }
  if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
    event.preventDefault();
    applyCommand(selected, event.key === 'Tab' ? false : true);
    return true;
  }
  return false;
}

export interface ComposerKeyContext {
  cmdOpen: boolean;
  matched: CommandInfo[];
  cmdIdx: number;
  applyCommand: (command: CommandInfo, execute?: boolean) => void;
  setCmdIdx: (updater: (index: number) => number) => void;
  setCmdOpen: (open: boolean) => void;
  historyKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
  emojiOpen: boolean;
  setEmojiOpen: (open: boolean) => void;
  submit: () => void;
  streaming: boolean;
  onStop: () => void;
}

/** 输入框键盘状态机：IME 合成保护 → 斜杠菜单导航 → Enter 发送 → ↑/↓ 历史 → Escape 关面板或停止任务。 */
export function handleComposerKey(event: React.KeyboardEvent<HTMLTextAreaElement>, ctx: ComposerKeyContext): void {
  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
  if (ctx.cmdOpen && ctx.matched.length > 0 && handleCommandMenuKey(event, ctx.matched, ctx)) return;
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    ctx.submit();
    return;
  }
  if (ctx.historyKeyDown(event)) return;
  if (event.key === 'Escape') {
    if (ctx.emojiOpen) {
      event.preventDefault();
      ctx.setEmojiOpen(false);
      return;
    }
    if (ctx.streaming) {
      event.preventDefault();
      ctx.onStop();
    }
  }
}
