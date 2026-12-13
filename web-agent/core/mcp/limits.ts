/** 单 MCP server 的调用配额（进程内、按 server 名共享）。 */
export class McpCallLimiter {
  private calls: number[] = [];
  private active = 0;
  constructor(
    private readonly maxPerMinute: number,
    private readonly maxConcurrent: number,
  ) {}

  acquire(): string | undefined {
    const now = Date.now();
    if (this.maxConcurrent > 0 && this.active >= this.maxConcurrent) {
      return `MCP server 并发调用超出配额（${this.maxConcurrent}）`;
    }
    if (this.maxPerMinute > 0) {
      this.calls = this.calls.filter((ts) => now - ts < 60_000);
      if (this.calls.length >= this.maxPerMinute) return `MCP server 调用频率超出配额（${this.maxPerMinute}/分钟）`;
      this.calls.push(now);
    }
    this.active++;
    return undefined;
  }

  release(): void {
    if (this.active > 0) this.active--;
  }

  get activeCalls(): number {
    return this.active;
  }
}
