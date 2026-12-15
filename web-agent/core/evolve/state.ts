import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginContext } from '../../kernel/plugin-api';
import type { EvolveState } from './types';

export interface EvolveStateStore {
  state: EvolveState;
  markDirty(): void;
  save(): void;
  slug(text: string): string;
  newId(): string;
  proposalFile(id: string): string | null;
}

export function createEvolveState(ctx: PluginContext, dir: string): EvolveStateStore {
  const stateFile = join(ctx.paths.data, 'evolve-state.json');
  let state: EvolveState = { toolStats: {}, questions: [] };
  try {
    const parsed = JSON.parse(readFileSync(stateFile, 'utf-8')) as EvolveState;
    if (parsed && typeof parsed === 'object') state = { toolStats: parsed.toolStats ?? {}, questions: parsed.questions ?? [] };
  } catch {
    /* 首次运行无状态文件 */
  }
  let dirty = false;
  const save = () => {
    if (!dirty) return;
    dirty = false;
    try {
      writeFileSync(stateFile, JSON.stringify(state), 'utf-8');
    } catch {
      /* 状态写盘失败不影响主流程 */
    }
  };
  const timer = setInterval(save, 20_000);
  (timer as { unref?: () => void }).unref?.();
  return {
    state,
    markDirty: () => {
      dirty = true;
    },
    save,
    slug: (text) =>
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'skill',
    newId: () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    proposalFile: (id) => {
      const safe = String(id ?? '').trim();
      return /^[a-z0-9]{1,64}$/.test(safe) ? join(dir, `${safe}.md`) : null;
    },
  };
}
