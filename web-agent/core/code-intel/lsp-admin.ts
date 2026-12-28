/**
 * LSP 服务器管理服务：真实握手测试（spawn + initialize + shutdown）与主流语言预设。
 * 由 code-intel 插件通过 ctx.provide('service:lsp-admin') 暴露给 server 层，避免 server 直接 import core。
 */
import { LspClient, type LspServerConfig } from './lsp';

export interface LspPreset {
  id: string;
  label: string;
  command: string;
  args: string[];
  extensions: string[];
  installHint: string;
}

export interface LspHandshakeReport {
  ok: boolean;
  checkedAt: number;
  durationMs: number;
  serverInfo?: { name?: string; version?: string };
  capabilities: string[];
  error?: string;
}

export const LSP_PRESETS: LspPreset[] = [
  {
    id: 'typescript',
    label: 'TypeScript / JavaScript',
    command: 'typescript-language-server',
    args: ['--stdio'],
    extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'],
    installHint: 'npm i -g typescript-language-server typescript',
  },
  {
    id: 'python',
    label: 'Python (pyright)',
    command: 'pyright-langserver',
    args: ['--stdio'],
    extensions: ['.py', '.pyi'],
    installHint: 'npm i -g pyright',
  },
  {
    id: 'rust',
    label: 'Rust (rust-analyzer)',
    command: 'rust-analyzer',
    args: [],
    extensions: ['.rs'],
    installHint: 'rustup component add rust-analyzer',
  },
  {
    id: 'cpp',
    label: 'C / C++ (clangd)',
    command: 'clangd',
    args: [],
    extensions: ['.c', '.cc', '.cpp', '.h', '.hpp'],
    installHint: '安装 LLVM/clangd 并确保 clangd 在 PATH 中',
  },
  {
    id: 'go',
    label: 'Go (gopls)',
    command: 'gopls',
    args: [],
    extensions: ['.go'],
    installHint: 'go install golang.org/x/tools/gopls@latest',
  },
];

export async function handshakeLspServer(cfg: LspServerConfig, root: string): Promise<LspHandshakeReport> {
  const checkedAt = Date.now();
  const client = new LspClient('handshake', cfg, root);
  try {
    await client.start();
    return {
      ok: true,
      checkedAt,
      durationMs: Date.now() - checkedAt,
      ...(client.serverInfo ? { serverInfo: client.serverInfo } : {}),
      capabilities: [...client.capabilities],
    };
  } catch (error) {
    return {
      ok: false,
      checkedAt,
      durationMs: Date.now() - checkedAt,
      capabilities: [],
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await client.stop().catch(() => undefined);
  }
}

export interface LspAdminService {
  presets: LspPreset[];
  handshake: (cfg: LspServerConfig, root: string) => Promise<LspHandshakeReport>;
}

export function createLspAdminService(): LspAdminService {
  return { presets: LSP_PRESETS, handshake: handshakeLspServer };
}
