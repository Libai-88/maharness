/** MCP 连接诊断聚合：尝试、失败、重连次数与时间戳，供 statusSnapshot 与管理工具读取。 */
import type { ServerStatus } from './protocol';

export interface ServerDiag {
  attempts: number;
  failures: number;
  reconnects: number;
  lastAttemptAt?: number;
  connectedAt?: number;
  lastErrorAt?: number;
  lastReconnectAt?: number;
  lastDurationMs?: number;
}

export type ServerDiagFields = Pick<
  ServerStatus,
  | 'attempt'
  | 'consecutiveFailures'
  | 'reconnectAttempts'
  | 'lastAttemptAt'
  | 'connectedAt'
  | 'lastErrorAt'
  | 'lastReconnectAt'
  | 'lastDurationMs'
>;

export class McpDiagnostics {
  private readonly entries = new Map<string, ServerDiag>();

  get(name: string): ServerDiag {
    let entry = this.entries.get(name);
    if (!entry) {
      entry = { attempts: 0, failures: 0, reconnects: 0 };
      this.entries.set(name, entry);
    }
    return entry;
  }

  fields(name: string): ServerDiagFields {
    const d = this.get(name);
    return {
      attempt: d.attempts,
      consecutiveFailures: d.failures,
      reconnectAttempts: d.reconnects,
      ...(d.lastAttemptAt !== undefined ? { lastAttemptAt: d.lastAttemptAt } : {}),
      ...(d.connectedAt !== undefined ? { connectedAt: d.connectedAt } : {}),
      ...(d.lastErrorAt !== undefined ? { lastErrorAt: d.lastErrorAt } : {}),
      ...(d.lastReconnectAt !== undefined ? { lastReconnectAt: d.lastReconnectAt } : {}),
      ...(d.lastDurationMs !== undefined ? { lastDurationMs: d.lastDurationMs } : {}),
    };
  }

  beginAttempt(name: string, reconnect: boolean): void {
    const d = this.get(name);
    const now = Date.now();
    d.attempts += 1;
    d.lastAttemptAt = now;
    if (reconnect) {
      d.reconnects += 1;
      d.lastReconnectAt = now;
    }
  }

  recordConnected(name: string, startedAt: number, finishedAt: number): void {
    const d = this.get(name);
    d.connectedAt = finishedAt;
    d.lastDurationMs = Math.max(0, finishedAt - startedAt);
    d.failures = 0;
  }

  recordFailure(name: string): void {
    const d = this.get(name);
    const now = Date.now();
    d.failures += 1;
    d.lastErrorAt = now;
    if (d.lastAttemptAt !== undefined) d.lastDurationMs = Math.max(0, now - d.lastAttemptAt);
  }

  clear(): void {
    this.entries.clear();
  }
}
