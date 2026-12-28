// ui/src/components/code-intel/lsp-draft.ts —— LSP 服务器编辑草稿与传输结构互转。
import type { LspServerConfigWire } from '../../generated/contracts';

export interface LspServerDraft {
  name: string;
  command: string;
  argsText: string;
  extensionsText: string;
  optionsText: string;
}

export function emptyDraft(): LspServerDraft {
  return { name: '', command: '', argsText: '', extensionsText: '', optionsText: '' };
}

export function draftFromServer(server: LspServerConfigWire): LspServerDraft {
  return {
    name: server.name,
    command: server.command,
    argsText: (server.args ?? []).join('\n'),
    extensionsText: (server.extensions ?? []).join(', '),
    optionsText: server.initializationOptions ? JSON.stringify(server.initializationOptions) : '',
  };
}

export function parseArgsText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function parseExtensionsText(text: string): string[] {
  return text
    .split(/[\s,，]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .map((item) => (item.startsWith('.') ? item : `.${item}`));
}

export function draftToServer(draft: LspServerDraft): { error: string } | { server: LspServerConfigWire } {
  const name = draft.name.trim();
  const command = draft.command.trim();
  if (!name) return { error: '请填写服务器名称（字母数字开头，可含 . _ -）' };
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.length > 32)
    return { error: '名称不合法：需字母数字开头，可含 . _ -，最多 32 个字符' };
  if (!command) return { error: '请填写启动命令' };
  const extensions = parseExtensionsText(draft.extensionsText);
  if (!extensions.length) return { error: '请至少填写一个扩展名，例如 .ts, .tsx' };
  let initializationOptions: Record<string, unknown> | undefined;
  if (draft.optionsText.trim()) {
    try {
      const parsed = JSON.parse(draft.optionsText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: '初始化选项必须是 JSON 对象' };
      initializationOptions = parsed as Record<string, unknown>;
    } catch {
      return { error: '初始化选项不是合法 JSON' };
    }
  }
  return {
    server: {
      name,
      command,
      args: parseArgsText(draft.argsText),
      extensions,
      ...(initializationOptions ? { initializationOptions } : {}),
    },
  };
}
