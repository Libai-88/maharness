/** API-01 补充：LSP 服务器配置管理契约（由 server/api-contract.ts 合并登记）。 */
export const LSP_CONTRACT_ENTRIES = [
  {
    method: 'GET' as const,
    path: '/api/lsp/servers',
    response: 'object' as const,
    description: '列出已配置的 language server（codeIntel.lsp）',
  },
  {
    method: 'PUT' as const,
    path: '/api/lsp/servers',
    response: 'object' as const,
    description: '保存 language server 配置（乐观 revision 校验）',
  },
  { method: 'DELETE' as const, path: '/api/lsp/servers/:name', response: 'object' as const, description: '删除指定 language server 配置' },
  {
    method: 'POST' as const,
    path: '/api/lsp/servers/test',
    response: 'object' as const,
    description: '对本机 language server 执行真实 initialize 握手测试',
  },
  { method: 'GET' as const, path: '/api/lsp/presets', response: 'object' as const, description: '主流语言 LSP 服务器预设' },
];

export const LSP_SCHEMAS: Record<string, Record<string, unknown>> = {
  'GET /api/lsp/servers': {
    type: 'object',
    required: ['revision', 'servers', 'count'],
    properties: { revision: { type: 'string' }, servers: { type: 'array' }, count: { type: 'integer' }, errors: { type: 'array' } },
  },
  'PUT /api/lsp/servers': {
    type: 'object',
    required: ['ok'],
    properties: { ok: { type: 'boolean' }, revision: { type: 'string' }, error: { type: 'string' } },
  },
  'DELETE /api/lsp/servers/:name': {
    type: 'object',
    required: ['ok'],
    properties: { ok: { type: 'boolean' }, removed: { type: 'string' }, revision: { type: 'string' }, error: { type: 'string' } },
  },
  'POST /api/lsp/servers/test': {
    type: 'object',
    required: ['ok', 'name', 'command', 'durationMs', 'checkedAt', 'capabilities'],
    properties: {
      ok: { type: 'boolean' },
      name: { type: 'string' },
      command: { type: 'string' },
      resolvedPath: { type: 'string' },
      durationMs: { type: 'integer' },
      checkedAt: { type: 'integer' },
      serverInfo: { type: 'object' },
      capabilities: { type: 'array' },
      error: { type: 'string' },
    },
  },
  'GET /api/lsp/presets': {
    type: 'object',
    required: ['presets'],
    properties: { presets: { type: 'array' } },
  },
};
