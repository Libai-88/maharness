import { commandsApi } from './api';
import { roleResetOf } from './session-helpers';
import { sys } from './voice';
import type { ChatMessage } from './types';

type SessionRow = { id: string };
type ActionData = { text?: string; action?: string; mode?: string; roleReset?: unknown; provider?: string; model?: string };

interface Deps {
  activeId: string | null;
  systemMsg: (content: string) => void;
  setSessions: (update: (prev: SessionRow[]) => SessionRow[]) => void;
  setSel: (next: { provider: string; model: string } | null) => void;
  createSession: () => Promise<unknown>;
  resetSessionView: () => void;
}

const modeName = (mode: string) => (mode === 'plan' ? '计划模式' : mode === 'goal' ? '目标模式' : '普通聊天');

function handleMode(data: ActionData, deps: Deps) {
  const mode = data.mode ?? 'normal';
  deps.setSessions((prev) => prev.map((s) => (s.id === deps.activeId ? { ...s, mode, ...roleResetOf(data.roleReset) } : s)));
  deps.systemMsg(sys.modeSet(modeName(mode)));
}

function handleModel(data: ActionData, deps: Deps) {
  const provider = data.provider ?? '';
  const model = data.model ?? '';
  deps.setSel({ provider, model });
  if (deps.activeId) deps.setSessions((prev) => prev.map((s) => (s.id === deps.activeId ? { ...s, provider, model } : s)));
  deps.systemMsg(sys.modelSet(model));
}

const handlers: Record<string, (data: ActionData, deps: Deps) => void | Promise<unknown>> = {
  new_session: (_data, deps) => deps.createSession(),
  clear: (_data, deps) => {
    deps.resetSessionView();
    deps.systemMsg(sys.cleared);
  },
  set_mode: handleMode,
  set_model: handleModel,
};

export interface CommandDeps {
  activeId: string | null;
  setMessages: (update: (prev: ChatMessage[]) => ChatMessage[]) => void;
  setSessions: never;
  setSel: Deps['setSel'];
  createSession: () => Promise<unknown>;
  resetSessionView: () => void;
}

/** 斜杠命令：交给后端解析后按 action 回放，输出统一走系统消息气泡。 */
export async function runSlashCommand(text: string, sid: string, deps: CommandDeps) {
  const systemMsg = (content: string) =>
    deps.setMessages((prev) => [...prev, { id: `cmd-${Date.now()}`, role: 'system', content, ts: Date.now() }]);
  try {
    const result = await commandsApi.exec(text, sid);
    if (result.type === 'message') {
      systemMsg(result.data?.text ?? '');
      return;
    }
    if (result.type !== 'action') {
      if (!result.ok) systemMsg(sys.commandFailed(result.error ?? '说不清为什么'));
      return;
    }
    const handler = handlers[result.data?.action ?? ''];
    await handler?.(result.data ?? {}, { ...deps, systemMsg } as unknown as Deps);
  } catch (err) {
    systemMsg(sys.commandFailed(err instanceof Error ? err.message : String(err)));
  }
}
