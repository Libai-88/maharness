import { useState } from 'react';
import type { Editor, Localize } from './shared';

export interface Confirmation {
  title: string;
  description: string;
  action: () => void;
}

/** 工作台界面态：当前页、编辑对象、搜索/帮助/番茄钟弹窗与确认框。 */
export function useWorkbenchUi() {
  const [view, setView] = useState('focus');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [search, setSearch] = useState(false);
  const [help, setHelp] = useState(false);
  const [pomoOpen, setPomoOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  return { view, setView, editor, setEditor, search, setSearch, help, setHelp, pomoOpen, setPomoOpen, confirmation, setConfirmation };
}

export type WorkbenchUi = ReturnType<typeof useWorkbenchUi>;

/** 生成上下文里的 confirm：把标题/动作包成确认框状态。 */
export function makeConfirm(setConfirmation: (confirmation: Confirmation | null) => void, L: Localize) {
  const fallback = L('请确认此操作。', 'Please confirm this action.');
  return (title: string, action: () => void, description = fallback) => setConfirmation({ title, description, action });
}
