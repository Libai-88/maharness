// server/run/delta-batcher.ts —— 文本 token 增量短时合批（ADR 0008 事件日志的有界写入节流）
//
// 设计契约：
// - 首 token / 空闲后首个 token 立即下发（lastEmitAt=0 或距上次落库已超过窗口），不增加首字延迟；
// - 稳态下同一类型相邻碎片在窗口内合并 text，最多每 intervalMs 落一次日志，单批不超过 maxChars；
// - 切换 delta/reasoning、遇到任意非文本事件、正常结束、异常或中止前都必须先 flushNow()，保证：
//   1) 事件相对工具卡/状态/终态的顺序不变；
//   2) 落库 seq 仍由 RunsRepo.append 顺序分配，严格连续不跳号；
//   3) 已产出的字符一个也不丢（计时器 unref 并在 flush/close 时清理）。
import type { AgentEvent } from '../../kernel/loop';

type TextDeltaEvent = Extract<AgentEvent, { type: 'delta' | 'reasoning' }>;

export interface TextDeltaBatcherOptions {
  intervalMs?: number;
  maxChars?: number;
  onFlush: (event: TextDeltaEvent) => void;
}

export class TextDeltaBatcher {
  private readonly intervalMs: number;
  private readonly maxChars: number;
  private readonly onFlush: (event: TextDeltaEvent) => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pendingType: 'delta' | 'reasoning' | null = null;
  private parts: string[] = [];
  private chars = 0;
  private lastEmitAt = 0;
  private closed = false;

  constructor(options: TextDeltaBatcherOptions) {
    this.intervalMs = options.intervalMs ?? 32;
    this.maxChars = options.maxChars ?? 240;
    this.onFlush = options.onFlush;
  }

  push(event: TextDeltaEvent): void {
    if (this.closed || !event.text) return;
    if (this.pendingType !== event.type) this.flushNow();
    this.pendingType = event.type;
    this.parts.push(event.text);
    this.chars += event.text.length;
    const elapsed = Date.now() - this.lastEmitAt;
    if (this.chars >= this.maxChars || elapsed >= this.intervalMs) {
      this.flushNow();
      return;
    }
    if (!this.timer) {
      const delay = Math.max(1, this.intervalMs - elapsed);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flushNow();
      }, delay);
      this.timer.unref?.();
    }
  }

  flushNow(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const type = this.pendingType;
    if (!type || !this.parts.length) {
      this.pendingType = null;
      return;
    }
    const text = this.parts.join('');
    this.parts = [];
    this.chars = 0;
    this.pendingType = null;
    this.lastEmitAt = Date.now();
    this.onFlush({ type, text } as TextDeltaEvent);
  }

  close(): void {
    this.closed = true;
    this.flushNow();
  }
}
