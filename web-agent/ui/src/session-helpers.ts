/**
 * ui/src/session-helpers.ts —— 会话模式/发送目标的纯函数
 *
 * 从 App.tsx 顶部拆出，避免入口文件继续被小工具函数占行数。
 */
export function roleResetOf(value: unknown) {
  return value === true ? { role: '' } : {};
}

export function sessionModePatch(mode: string) {
  return { mode, ...roleResetOf(mode === 'normal') };
}

export const sendTarget = (text: string, activeId: string | null) =>
  text.trim() && (activeId || text.trim().startsWith('/')) ? (activeId ?? '') : null;
