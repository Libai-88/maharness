import type { Kernel } from '../../kernel';
import type { Store } from '../db';
import type { ServerLifecycle } from '../lifecycle';
import type { RunService } from '../run-service';
import { McpLoopbackBridge } from './bridge';
import { createHostLoopbackDeps } from './default-deps';

let activeBridge: McpLoopbackBridge | undefined;

/** 当前进程启用的 loopback 回桥（仅 MAHARNESS_MCP_LOOPBACK=1 时存在）；调用方据此为外部父轮次签发凭据。 */
export function getLoopbackBridge(): McpLoopbackBridge | undefined {
  return activeBridge;
}

export interface StartLoopbackOptions {
  enabled: boolean;
  kernel: Kernel;
  store: Store;
  runs: RunService;
  lifecycle?: ServerLifecycle;
}

/**
 * 显式开启（MAHARNESS_MCP_LOOPBACK=1）时启动仅监听 127.0.0.1 的 MCP 回桥。
 * 父轮次进入终态（completed/failed/cancelled/interrupted）即撤销该轮次凭据并取消未完成子任务。
 */
export function startLoopbackBridge(options: StartLoopbackOptions): McpLoopbackBridge | undefined {
  if (!options.enabled) return undefined;
  const bridge = new McpLoopbackBridge({ deps: createHostLoopbackDeps(options.kernel, options.store, options.runs) });
  activeBridge = bridge;
  void bridge.start().catch(() => {
    if (activeBridge === bridge) activeBridge = undefined;
  });
  const off = options.runs.onTerminal((runId) => {
    void bridge.revokeByRun(runId, 'parent_turn_ended');
  });
  options.lifecycle?.defer(async () => {
    off();
    await bridge.close();
    if (activeBridge === bridge) activeBridge = undefined;
  });
  return bridge;
}
