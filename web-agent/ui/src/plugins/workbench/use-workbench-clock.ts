import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { day } from '../../../../plugins/workbench/model';
import type { WorkbenchStore } from './store';

export interface Clock {
  end: number;
  phase: 'work' | 'break';
  task: string;
}

interface ClockDeps {
  store: WorkbenchStore;
  prefs: { pomoMin: number; pomoBreak: number };
  L: (zh: string, en: string) => string;
  today?: () => string;
}

/** 番茄钟：状态、每秒计时、专注完成落库与标题倒计时。 */
export function useWorkbenchClock({ store, prefs, L, today = day }: ClockDeps) {
  const [clock, setClockState] = useState<Clock | null>(null);
  const [now, setNow] = useState(Date.now());
  const [pomoTask, setPomoTask] = useState('');
  const clockRef = useRef<Clock | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const setClock = useCallback((next: Clock | null) => {
    clockRef.current = next;
    setClockState(next);
    setNow(Date.now());
  }, []);

  const startPomo = (id: string) => {
    setPomoTask(id);
    if (!clockRef.current) setClock({ end: Date.now() + prefs.pomoMin * 60000, phase: 'work', task: id });
  };

  useEffect(() => {
    const tick = window.setInterval(() => {
      const stamp = Date.now();
      const current = clockRef.current;
      setNow(stamp);
      if (!current || stamp < current.end) return;
      if (current.phase === 'work') {
        setClock({ end: stamp + prefsRef.current.pomoBreak * 60000, phase: 'break', task: current.task });
        store.commit((draft) => {
          const task = draft.tasks.find((item) => item.id === current.task);
          if (task) {
            task.pomo++;
            task.updatedAt = stamp;
          }
          draft.meta.pomoLog[today()] = (Number(draft.meta.pomoLog[today()]) || 0) + 1;
        }, false);
        toast.success(L('专注完成，休息一下。', 'Focus complete. Time for a break.'));
      } else {
        setClock(null);
        toast.success(L('休息结束', 'Break complete'));
      }
    }, 1000);
    return () => window.clearInterval(tick);
  }, [L, setClock, store, today]);

  const seconds = clock ? Math.max(0, Math.ceil((clock.end - now) / 1000)) : prefs.pomoMin * 60;
  const time = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  useEffect(() => {
    document.title = clock ? `${time} · ${L('办公工作台', 'Workbench')}` : L('办公工作台', 'Workbench');
  }, [clock, L, time]);

  return { clock, time, pomoTask, setPomoTask, setClock, startPomo };
}
