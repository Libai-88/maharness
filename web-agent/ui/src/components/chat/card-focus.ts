import { useEffect, useState, type KeyboardEvent, type RefObject } from 'react';
import type { CardActionInput, CardViewWire } from '../../cards-api';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) => !element.hasAttribute('hidden'));
}

/** 内联卡片挂载时若页面没有焦点控件则聚焦首个可交互元素；卸载时把焦点归还给进入前的控件。 */
export function useCardFocus(rootRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!previous || previous === document.body) focusableWithin(root)[0]?.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      const focusWasInside = !active || active === document.body || root.contains(active);
      if (focusWasInside && previous && previous.isConnected && previous !== document.body) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [rootRef]);
}

export function useCardAction(card: CardViewWire, onRespond: (card: CardViewWire, action: CardActionInput) => Promise<void>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const run = async (action: CardActionInput, afterSuccess?: () => void) => {
    setPending(true);
    setError('');
    try {
      await onRespond(card, action);
      afterSuccess?.();
    } catch (reason) {
      setError(cardErrorMessage(reason));
      setPending(false);
    }
  };
  return { pending, error, run, setError };
}

export function cardErrorMessage(error: unknown): string {
  const detail = error as { code?: string; message?: string } | undefined;
  if (detail?.code === 'CARD_EXPIRED') return '这张卡片已过期，请让助手重新发起。';
  if (detail?.code === 'CARD_ALREADY_ANSWERED' || detail?.code === 'CARD_CANCELLED') return '这张卡片已处理或取消，不能再次提交。';
  if (detail?.code === 'SECRET_VAULT_UNAVAILABLE') return '本机加密保管库尚未就绪（缺少主密钥），密钥没有保存。';
  if (detail?.code === 'CARD_TOKEN_INVALID' || detail?.code === 'CARD_TOKEN_REQUIRED')
    return '卡片凭据已失效，正在重新获取列表，请稍后重试。';
  return detail?.message ? String(detail.message) : '提交失败，请稍后重试';
}

/** 方向键在选项按钮之间移动焦点（WAI-ARIA APG 单组控件键盘模式）。 */
export function handleOptionArrowKeys(event: KeyboardEvent<HTMLElement>): void {
  const keys = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const scope = event.currentTarget.matches('button') ? event.currentTarget.parentElement : event.currentTarget;
  const buttons = Array.from(scope?.querySelectorAll<HTMLButtonElement>('button') ?? []);
  if (!buttons.length) return;
  event.preventDefault();
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  let next = current < 0 ? 0 : current;
  if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = buttons.length - 1;
  else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (current + 1 + buttons.length) % buttons.length;
  else next = (current - 1 + buttons.length) % buttons.length;
  buttons[next]?.focus();
}
