import { useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { api } from '../../api';
import { materialApi, type MaterialRef } from '../../material-api';
import { openSession, type Row } from './types';

type Mutate = (fn: () => Promise<unknown>) => Promise<boolean>;
type SetBusy = (busy: boolean) => void;

export interface LegacyCard {
  id: string;
  title: string;
  status: string;
}

export function useLegacyCards() {
  const [legacy, setLegacy] = useState<LegacyCard[]>();
  const openHistory = () => {
    void api<{ cards: LegacyCard[] }>('/api/plugins/todo/board/cards')
      .then((value) => setLegacy(value.cards))
      .catch((error) => toast.error(String(error)));
  };
  return { legacy, setLegacy, openHistory };
}

export function patchItem(item: Row, change: Record<string, unknown>) {
  return api(`/api/items/${encodeURIComponent(item.id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ revision: item.revision, ...change }),
  });
}

export async function executeItem(item: Row, newAttempt: boolean, mutate: Mutate) {
  await mutate(async () => {
    const value = await api<{ sessionId: string }>(`/api/items/${item.id}/execute`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ revision: item.revision, newAttempt }),
    });
    openSession(value.sessionId);
  });
}

export function useItemNames(editing: Row | undefined, detail: string | undefined, items: Row[]) {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    const refs = editing?.materials ?? items.find((item) => item.id === detail)?.materials ?? [];
    void Promise.all(
      refs.map(async (ref) => {
        try {
          return [ref.id, (await materialApi.get(ref.id)).name] as const;
        } catch {
          return [ref.id, '文件不可用'] as const;
        }
      }),
    ).then((entries) => {
      if (alive) setNames((current) => ({ ...current, ...Object.fromEntries(entries) }));
    });
    return () => {
      alive = false;
    };
  }, [editing?.materials, detail, items]);
  return names;
}

export function useQuickAdd(mutate: Mutate) {
  const [quick, setQuick] = useState('');
  const operation = useRef({ title: '', id: '' });
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!quick.trim()) return;
    if (operation.current.title !== quick) operation.current = { title: quick, id: crypto.randomUUID() };
    const ok = await mutate(() =>
      api('/api/items', {
        method: 'POST',
        body: JSON.stringify({
          title: quick,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          operationId: operation.current.id,
        }),
      }),
    );
    if (ok) {
      setQuick('');
      operation.current = { title: '', id: '' };
    }
  }
  return { quick, setQuick, add };
}

export function useItemEditor(mutate: Mutate, setBusy: SetBusy) {
  const [editing, setEditing] = useState<Row>();
  const [workspacePath, setWorkspacePath] = useState('');
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const ok = await mutate(() =>
      patchItem(editing, {
        title: editing.title,
        note: editing.note,
        prio: editing.prio,
        due: editing.due,
        dueTime: editing.dueTime ?? '',
        timeZone: editing.timeZone,
        repeat: editing.repeat,
        pid: editing.pid,
        materials: editing.materials,
      }),
    );
    if (ok) setEditing(undefined);
  }
  async function attachFiles(files: FileList | null) {
    if (!editing || !files) return;
    setBusy(true);
    try {
      if (editing.materials.length + files.length > 10) throw new Error('最多关联10个文件');
      const added: MaterialRef[] = [];
      for (const file of Array.from(files)) {
        const value = await materialApi.upload(file);
        added.push({ id: value.id, version: value.version });
      }
      setEditing((current) => (current ? { ...current, materials: [...current.materials, ...added] } : current));
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  }
  const execute = (item: Row, newAttempt = false) => executeItem(item, newAttempt, mutate);
  return { editing, setEditing, workspacePath, setWorkspacePath, save, attachFiles, execute };
}
