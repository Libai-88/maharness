// ui/src/hooks/useCards.ts —— 当前聊天会话的待处理交互卡片（question / secret），订阅卡片事件自动刷新。
import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeEvents } from '../api';
import { cardsApi, type CardActionInput, type CardViewWire } from '../cards-api';

export function useCards(activeId?: string | null) {
  const [cards, setCards] = useState<CardViewWire[]>([]);
  const requestSeq = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const response = await cardsApi.list({ status: 'pending', limit: 100 });
      const visible = response.cards.filter((card) => card.kind !== 'approval' && !!activeId && card.sessionId === activeId);
      if (seq === requestSeq.current) setCards(visible);
    } catch {
      /* 对话服务未就绪或临时断线时保留当前列表，由后续事件/切换重试 */
    }
  }, [activeId]);

  useEffect(() => {
    void refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 250);
    };
    const off = subscribeEvents(
      (event) => {
        if (event.type.startsWith('card.') || event.type === 'coding.updated') schedule();
      },
      (state) => {
        if (state === 'open') schedule();
      },
    );
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [refresh]);

  const respond = useCallback(
    async (card: CardViewWire, action: CardActionInput) => {
      const response = await cardsApi.respond(card.id, action, card.cardToken);
      if (response.ok === false) throw new Error(response.error ?? '卡片响应失败');
      setCards((previous) => previous.filter((item) => item.id !== card.id));
      await refresh();
    },
    [refresh],
  );

  return { cards, refresh, respond };
}
