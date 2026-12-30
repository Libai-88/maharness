/**
 * server/routes/command-helpers.ts —— 命令解析与列表合并（供 commands.ts 使用，控制路由函数体量）
 */
import type { getChatRuntime } from './shared';
import { listImportedCommands } from '../claude-import/service';

export const BUILTIN_COMMANDS: [string, string, string][] = [
  ['help', '', '列出全部可用命令'],
  ['new', '', '新建会话'],
  ['clear', '', '清空当前会话的消息'],
  ['plan', '', '切换会话到计划模式'],
  ['goal', '', '切换会话到目标模式'],
  ['normal', '', '切换回普通模式'],
  ['model', '<名称>', '切换模型（如 /model deepseek-chat）'],
];

/** 按 Provider 标识/名称或已启用模型名解析 /model 参数 */
export function resolveModel(providers: NonNullable<ReturnType<typeof getChatRuntime>>['providers'] | undefined, arg: string) {
  const provider = providers?.find((x) => x.id === arg || x.label.toLowerCase() === arg.toLowerCase());
  if (provider) return { provider, model: provider.defaultModel };
  return providers
    ?.flatMap((x) => (x.models ?? []).filter((m) => m.enabled).map((m) => ({ provider: x, model: m.modelId })))
    .find((x) => x.model === arg);
}

export function buildCommandList(dataDir: string, pluginCmds: Array<{ command: { name: string; description: string } }>) {
  const plugin = pluginCmds.map((c) => ({
    name: c.command.name,
    usage: '',
    description: c.command.description,
    source: 'plugin' as const,
  }));
  const builtin = BUILTIN_COMMANDS.map(([name, usage, description]) => ({ name, usage, description, source: 'builtin' as const }));
  const imported = listImportedCommands(dataDir).map((c) => ({
    name: c.name,
    usage: c.argumentHint,
    description: c.description,
    source: 'claude-import' as const,
  }));
  return [...builtin, ...plugin, ...imported];
}

export function buildHelpLines(
  pluginCmds: Array<{ command: { name: string; description: string } }>,
  imported: Array<{ name: string; argumentHint: string; description: string }>,
) {
  const base: Array<[string, string, string]> = [
    ...BUILTIN_COMMANDS,
    ...pluginCmds.map((c) => [c.command.name, '', c.command.description] as [string, string, string]),
    ...imported.map((c) => [c.name, c.argumentHint, c.description] as [string, string, string]),
  ];
  return `可用命令：\n${base.map(([n, p, d]) => `/${n}${p ? ` ${p}` : ''} — ${d}`).join('\n')}`;
}

/** 非内置命令分发：优先已导入 Claude 命令模板（渲染提示词），其次插件注册命令。 */
export async function runNonBuiltinCommand(
  cmdCaps: Array<{ command: { name: string; handler: (args: string[]) => string | Promise<string> } }>,
  importedText: string | null,
  name: string,
  rest: string[],
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (importedText !== null)
    return { status: 200, body: { ok: true, type: 'action', data: { action: 'send_prompt', text: importedText } } };
  const cmd = cmdCaps.find((c) => c.command.name === name);
  if (!cmd) return { status: 404, body: { ok: false, error: `未知命令: /${name}（输入 /help 查看全部命令）` } };
  try {
    const text = String(await cmd.command.handler(rest));
    return { status: 200, body: { ok: true, type: 'message', data: { text } } };
  } catch (err) {
    return { status: 400, body: { ok: false, error: err instanceof Error ? err.message : String(err) } };
  }
}
