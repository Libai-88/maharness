import type { PluginContext } from '../../kernel/plugin-api';
import type { MemoryRuntime } from './runtime';
import { registerMemoryFactTools } from './tools-facts';
import { registerMemoryBlockTools } from './tools-blocks';

export function registerMemoryTools(ctx: PluginContext, runtime: MemoryRuntime): void {
  registerMemoryFactTools(ctx, runtime);
  registerMemoryBlockTools(ctx, runtime);
}
