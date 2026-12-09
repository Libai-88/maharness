/**
 * core/chat/agent-tool-call.ts —— 单次工具调用的编排入口。
 *
 * 执行前检查（preflight）→ 执行器与审批（invoke）→ 由调用方做结果回填。
 */
import { runToolInvoke } from './agent-tool-invoke';
import { runToolPreflight, type ToolCallOutcome, type ToolCallSlot } from './agent-tool-preflight';
import type { AgentEvent, KernelLike } from '../../kernel/plugin-api';

export { summarize, type ToolCallInput, type ToolCallSlot, type ToolCallOutcome } from './agent-tool-preflight';

export async function* runToolCallFor(kernel: KernelLike, input: ToolCallSlot): AsyncGenerator<AgentEvent, ToolCallOutcome> {
  const pre = yield* runToolPreflight(input);
  if (pre.kind !== 'ready') return pre;
  return yield* runToolInvoke(kernel, input, pre);
}
