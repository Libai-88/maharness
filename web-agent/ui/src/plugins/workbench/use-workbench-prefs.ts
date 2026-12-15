import { useState } from 'react';
import { toast } from 'sonner';
import type { Preferences } from './Tasks';

const KEY = 'pd_wb_uipref';

function readPreferences(): Preferences {
  let saved: Partial<Preferences> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
  } catch {}
  const pick = <T>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);
  return {
    ...saved,
    taskView: pick(saved.taskView, ['list', 'board', 'matrix', 'timeline', 'month'], 'list'),
    boardGroup: pick(saved.boardGroup, ['prio', 'proj', 'tag'], 'prio'),
    taskSort: pick(saved.taskSort, ['def', 'prio', 'due', 'new', 'title'], 'def'),
    navCollapsed: !!saved.navCollapsed,
    qaOpen: !!saved.qaOpen,
    nudgeHidden: !!saved.nudgeHidden,
    pomoMin: Number(saved.pomoMin) >= 1 && Number(saved.pomoMin) <= 180 ? Number(saved.pomoMin) : 25,
    pomoBreak: Number(saved.pomoBreak) >= 1 && Number(saved.pomoBreak) <= 60 ? Number(saved.pomoBreak) : 5,
  };
}

/** 工作台界面偏好：localStorage 读写与校验。 */
export function useWorkbenchPrefs() {
  const [prefs, setPreferences] = useState(readPreferences);
  const setPrefs = (patch: Partial<Preferences>) =>
    setPreferences((current) => {
      const next = { ...current, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch (error) {
        toast.error(String(error));
      }
      return next;
    });
  return { prefs, setPrefs };
}
