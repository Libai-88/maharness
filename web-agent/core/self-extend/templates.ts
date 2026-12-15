import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// 项目根 = 本文件上溯两级（core/self-extend/templates.ts → <root>/）
export const rootDir = fileURLToPath(new URL('../..', import.meta.url));
export const userPluginsDir = join(rootDir, 'plugins');

/** 内置插件 id（防止 Agent 自建插件与产品内置能力冲突）。 */
export const CORE_IDS = new Set<string>(
  (() => {
    try {
      return readdirSync(join(rootDir, 'core'), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      return [];
    }
  })(),
);

export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const MAX_SOURCE_CHARS = 200_000;

/** 默认骨架源码（Agent 不传 source 时生成；通常 Agent 会传入完整实现） */
export function defaultSource(id: string, name: string): string {
  return `/**
 * plugins/${id}/index.ts —— 由 Agent 自我扩展创建（${name}）
 */
import type { Plugin } from '../../kernel/plugin-api';

export default {
  id: '${id}',
  name: '${name}',
  version: '0.1.0',
  onLoad(ctx) {
    ctx.register({
      kind: 'tool',
      tool: {
        version: '2.0.0',
        permissions: [],
        name: '${id}_hello',
        description: '示例工具：返回问候语（可改成你的真实能力）',
        sideEffect: 'none',
        parameters: { type: 'object', properties: {} },
        outputSchema: { type: 'object', required: ['message'], properties: { message: { type: 'string' } } },
        async handler() {
          return { ok: true, data: { message: 'hello from ${id}' } };
        },
      },
    });
  },
} satisfies Plugin;
`;
}
