import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import { caretAllowsHistory, readDraft, readHistory, writeDraft, writeHistory } from '../chat/composer-storage';

const MAX_HISTORY = 50;

function useHistoryCursor() {
  const histIdxRef = useRef(-1);
  const histDraftRef = useRef('');
  const resetHistory = useCallback(() => {
    histIdxRef.current = -1;
    histDraftRef.current = '';
  }, []);
  return { histIdxRef, histDraftRef, resetHistory };
}

function usePersistedDraft(sessionKey: string | undefined, resetHistory: () => void) {
  const [input, setInputState] = useState(() => readDraft(sessionKey));
  const inputValueRef = useRef(input);
  inputValueRef.current = input;
  const prevKeyRef = useRef(sessionKey);

  useEffect(() => {
    resetHistory();
    const prevKey = prevKeyRef.current;
    prevKeyRef.current = sessionKey;
    const saved = readDraft(sessionKey);
    // 新会话草稿桶首次落到新建会话 id 时携带当前未发送草稿，避免后台建会话完成瞬间吞掉输入；
    // 仅对「空会话键 → 新会话」生效，正常 A/B 会话切换仍严格隔离恢复目标会话草稿。
    if (sessionKey && !prevKey) {
      const pending = inputValueRef.current || readDraft(undefined);
      if (pending && !saved) {
        writeDraft(sessionKey, pending);
        writeDraft(undefined, '');
        inputValueRef.current = pending;
        setInputState(pending);
        return;
      }
    }
    inputValueRef.current = saved;
    setInputState(saved);
  }, [resetHistory, sessionKey]);

  const applyInput = useCallback(
    (value: string | ((prev: string) => string)) => {
      const next = typeof value === 'function' ? value(inputValueRef.current) : value;
      inputValueRef.current = next;
      setInputState(next);
      writeDraft(sessionKey, next);
    },
    [sessionKey],
  );

  return { input, applyInput };
}

function useHistoryBrowser(input: string, applyInput: (value: string) => void, cursor: ReturnType<typeof useHistoryCursor>) {
  const { histIdxRef, histDraftRef, resetHistory } = cursor;
  const [inputHist, setInputHist] = useState<string[]>(() => readHistory());
  const inputHistRef = useRef(inputHist);
  inputHistRef.current = inputHist;

  const pushHistory = useCallback((recordText: string | null) => {
    if (!recordText) return;
    const nextHist = [recordText, ...inputHistRef.current.filter((item) => item !== recordText)].slice(0, MAX_HISTORY);
    inputHistRef.current = nextHist;
    setInputHist(nextHist);
    writeHistory(nextHist);
  }, []);

  const historyKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      const idx = histIdxRef.current;
      if (!inputHist.length) return false;
      if (event.key === 'ArrowUp' && (idx >= 0 || caretAllowsHistory(event.currentTarget, input))) {
        event.preventDefault();
        if (idx < 0) histDraftRef.current = input;
        const next = Math.min(idx + 1, inputHist.length - 1);
        histIdxRef.current = next;
        applyInput(inputHist[next] ?? '');
        return true;
      }
      if (event.key === 'ArrowDown' && idx >= 0) {
        event.preventDefault();
        const next = idx - 1;
        histIdxRef.current = next;
        applyInput(next >= 0 ? (inputHist[next] ?? '') : histDraftRef.current);
        return true;
      }
      return false;
    },
    [applyInput, histDraftRef, histIdxRef, input, inputHist],
  );

  return { historyKeyDown, pushHistory, resetHistory };
}

/**
 * 输入框文本、按会话草稿隔离持久化与方向键历史浏览状态机。
 * - 手动 setInput 会重置历史游标并同步写 localStorage 草稿；
 * - consumeInput 在发送后清空草稿并（按原 submit 规则）记入历史；
 * - 切换会话时恢复目标会话已存草稿并清空历史游标。
 */
export function useComposerDraftHistory(sessionKey: string | undefined): {
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  consumeInput: (recordText: string | null) => void;
  historyKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
} {
  const cursor = useHistoryCursor();
  const { input, applyInput } = usePersistedDraft(sessionKey, cursor.resetHistory);
  const { historyKeyDown, pushHistory, resetHistory } = useHistoryBrowser(input, applyInput, cursor);

  const setInput = useCallback<Dispatch<SetStateAction<string>>>(
    (value) => {
      resetHistory();
      applyInput(value);
    },
    [applyInput, resetHistory],
  );

  const consumeInput = useCallback(
    (recordText: string | null) => {
      pushHistory(recordText);
      resetHistory();
      applyInput('');
    },
    [applyInput, pushHistory, resetHistory],
  );

  return { input, setInput, consumeInput, historyKeyDown };
}
