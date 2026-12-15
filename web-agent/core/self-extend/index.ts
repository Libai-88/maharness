/**
 * core/self-extend/index.ts —— 自我扩展插件（maharness 核心理念）
 * 「万物都是插件，agent 可以自己定义自己」：
 *   create_plugin  —— 生成插件骨架（plugin.json + index.ts）写入 plugins/ 现场目录，
 *                     热加载后回传状态；失败时回传错误信息，供 Agent 修复迭代。
 *   plugin_status  —— 查看 plugins/ 现场插件的加载状态 / 能力 / 错误。
 * 内核与 core/ 保持不变：新能力 = 新插件，由 Agent 自己写出（只写 plugins/ 外部空间）。
 */
import type { Plugin } from '../../kernel/plugin-api';
import { TaskPlugins } from './runtime';
import { trackPluginRuntime } from './runtime-state';
import { registerSelfExtendHooks } from './hooks';
import { registerSelfExtendTools } from './tools';

export default {
  id: 'self-extend',
  name: '自我扩展',
  version: '0.1.0',
  onLoad(ctx) {
    ctx.provide('service:task-plugins', new TaskPlugins(ctx.kernel));
    const runtime = trackPluginRuntime(ctx);
    registerSelfExtendHooks(ctx);
    registerSelfExtendTools(ctx, runtime);
    ctx.logger.info('工具就绪: create_plugin / plugin_status —— Agent 可以自己定义自己');
  },
} satisfies Plugin;
