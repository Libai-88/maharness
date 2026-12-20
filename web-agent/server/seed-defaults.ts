/** server/seed-defaults.ts —— 默认人设种子（只补空缺，不覆盖用户编辑） */
import { DEFAULT_PERSONA, type Store } from './db';

/** 首次启动时写入默认人设；库里已有任意人设时保持原样。 */
export function seedDefaultPersona(store: Store): boolean {
  if (store.listPersonas().length > 0) return false;
  store.upsertPersona({ id: DEFAULT_PERSONA.id, name: DEFAULT_PERSONA.name, content: DEFAULT_PERSONA.content, sortOrder: 0 });
  console.log('[seed] 已写入默认人设（可在网页端「设置」编辑）');
  return true;
}
