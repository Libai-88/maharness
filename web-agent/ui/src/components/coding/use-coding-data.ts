// ui/src/components/coding/use-coding-data.ts —— 编码会话面板的数据加载、SSE 刷新与卡片响应 hooks。
import { useCallback, useEffect, useState } from 'react';
import { subscribeEvents } from '../../api';
import { cardsApi, type CardActionInput, type CardViewWire } from '../../cards-api';
import { codingApi } from '../../coding-api';
import { localEnginesApi } from '../../local-engines-api';
import { workspacesApi } from '../../workspace-api';
import type { WorkspaceInfo } from '../../workspace-types';
import type { CodingDiffWire, CodingSessionDetailResponse, CodingSessionWire, LocalEngineWire } from '../../generated/contracts';
import { errorText } from './coding-format';

export function useDebouncedValue<T>(value: T, delayMs = 200): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function useCodingRefresh() {
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((value) => value + 1), []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        setTick((value) => value + 1);
      }, 350);
    };
    const off = subscribeEvents(
      (event) => {
        if (event.type === 'coding.updated' || event.type.startsWith('card.')) schedule();
      },
      (state) => {
        if (state === 'open') schedule();
      },
    );
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, []);
  return { tick, bump };
}

export function useCodingOptions() {
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
  const [engines, setEngines] = useState<LocalEngineWire[]>([]);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [workspaceList, engineResponse] = await Promise.all([workspacesApi.list(), localEnginesApi.get().catch(() => null)]);
        if (!alive) return;
        setWorkspaces(workspaceList);
        setEngines((engineResponse?.engines ?? []).filter((engine) => engine.enabled && engine.allowWrite));
      } catch {
        /* 工作区/引擎列表加载失败不阻塞已有会话查看 */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  return { workspaces, engines };
}

export function useCodingSessions(tick: number, query = '', status: 'all' | 'active' | 'merged' = 'all') {
  const [sessions, setSessions] = useState<CodingSessionWire[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const normalized = query.trim();
        const response = await codingApi.listSessions({
          ...(normalized ? { q: normalized } : {}),
          ...(status !== 'all' ? { status } : {}),
        });
        if (!alive) return;
        setSessions(response.sessions);
        setSelectedId((previous) => {
          if (previous && response.sessions.some((session) => session.id === previous)) return previous;
          return response.sessions.find((session) => session.status === 'active')?.id ?? response.sessions[0]?.id ?? '';
        });
        setError('');
      } catch (reason) {
        if (alive) setError(errorText(reason));
      }
    })();
    return () => {
      alive = false;
    };
  }, [tick, query, status]);
  return { sessions, setSessions, selectedId, setSelectedId, error };
}

export function useCodingDetail(selectedId: string, tick: number) {
  const [detail, setDetail] = useState<CodingSessionDetailResponse | null>(null);
  const [diff, setDiff] = useState<CodingDiffWire | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDiff(null);
      setError('');
      return;
    }
    let alive = true;
    setLoading(true);
    setError('');
    void (async () => {
      try {
        const sessionDetail = await codingApi.getSession(selectedId);
        if (!alive) return;
        setDetail(sessionDetail);
        const diffResponse = await codingApi.getDiff(selectedId).catch(() => null);
        if (alive) setDiff(diffResponse?.diff ?? null);
      } catch (reason) {
        if (alive) {
          setError(errorText(reason));
          setDiff(null);
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [selectedId, tick]);
  return { detail, diff, loading, error };
}

export function useCodingCards(selectedId: string, tick: number) {
  const [cards, setCards] = useState<CardViewWire[]>([]);
  useEffect(() => {
    if (!selectedId) {
      setCards([]);
      return;
    }
    let alive = true;
    void cardsApi
      .list({ codingSessionId: selectedId, status: 'all', limit: 60 })
      .then((response) => {
        if (alive) setCards(response.cards);
      })
      .catch(() => {
        if (alive) setCards([]);
      });
    return () => {
      alive = false;
    };
  }, [selectedId, tick]);
  return cards;
}

export function useCodingRespond(bump: () => void) {
  return useCallback(
    async (card: CardViewWire, action: CardActionInput) => {
      const response = await cardsApi.respond(card.id, action, card.cardToken);
      if (response.ok === false) throw new Error(response.error ?? '卡片响应失败');
      bump();
    },
    [bump],
  );
}
