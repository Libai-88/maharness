import { useState } from 'react';
import { CircleHelp, Moon, Sun, Timer, Undo2 } from 'lucide-react';
import type { Clock } from './use-workbench-clock';
import { english, L, navigation, store } from './workbench-runtime';
import { Button } from '@/components/ui/button';
import { SidebarTrigger } from '@/components/ui/sidebar';

interface TopbarProps {
  title: string;
  view: string;
  clock: Clock | null;
  time: string;
  pomoMin: number;
  onPomo: () => void;
  onHelp: () => void;
}

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="wb-icon-btn"
      aria-label={L('切换主题', 'Toggle theme')}
      onClick={() => {
        const next = !document.documentElement.classList.contains('dark');
        localStorage.setItem('maharness-theme', next ? 'dark' : 'light');
        document.documentElement.classList.toggle('dark', next);
        document.documentElement.dataset.theme = next ? 'dark' : 'light';
        setDark(next);
      }}
    >
      {dark ? <Sun aria-hidden /> : <Moon aria-hidden />}
    </Button>
  );
}

function TimerChip({ clock, time, pomoMin, onPomo }: Pick<TopbarProps, 'clock' | 'time' | 'pomoMin' | 'onPomo'>) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="wb-timer"
      data-running={!!clock}
      data-phase={clock?.phase || 'focus'}
      onClick={onPomo}
      aria-label={clock ? `${L('专注计时', 'Focus timer')} ${time}` : undefined}
    >
      <Timer aria-hidden />
      <span className="wb-timer-clock">{clock ? time : L('专注', 'Focus')}</span>
      {!clock && (
        <span className="wb-timer-len" aria-hidden>
          {String(pomoMin).padStart(2, '0')}:00
        </span>
      )}
      {clock && (
        <span className="wb-timer-phase" aria-hidden>
          {clock.phase === 'break' ? L('休息', 'Break') : L('专注中', 'Focus')}
        </span>
      )}
      <span className="sr-only">{L('番茄钟', 'Pomodoro timer')}</span>
    </Button>
  );
}

function LangButton() {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="wb-lang-btn"
      onClick={() => {
        const url = new URL(location.href);
        url.searchParams.set('lang', english ? 'zh' : 'en');
        location.assign(url);
      }}
    >
      {english ? '中' : 'EN'}
      <span className="sr-only">{L('切换到中文', 'Switch to English')}</span>
    </Button>
  );
}

export function WorkbenchTopbar({ title, view, clock, time, pomoMin, onPomo, onHelp }: TopbarProps) {
  const index =
    Math.max(
      0,
      navigation.findIndex((item) => item.id === view),
    ) + 1;
  return (
    <header className="wb-topbar">
      <SidebarTrigger aria-label={L('切换导航', 'Toggle navigation')} className="wb-icon-btn wb-sidebar-trigger" />
      <div className="wb-topbar-heading">
        <span className="wb-topbar-station" aria-hidden>
          {L('工位', 'STATION')} {String(index).padStart(2, '0')}
        </span>
        <h1>{title}</h1>
      </div>
      <div className="wb-topbar-tools">
        <TimerChip clock={clock} time={time} pomoMin={pomoMin} onPomo={onPomo} />
        <span className="wb-topbar-sep" aria-hidden />
        <Button variant="ghost" size="icon-sm" className="wb-icon-btn" aria-label={L('撤销', 'Undo')} onClick={() => store.undo()}>
          <Undo2 aria-hidden />
        </Button>
        <ThemeToggle />
        <LangButton />
        <Button variant="ghost" size="icon-sm" className="wb-icon-btn" aria-label={L('快捷键', 'Keyboard shortcuts')} onClick={onHelp}>
          <CircleHelp aria-hidden />
        </Button>
      </div>
    </header>
  );
}
