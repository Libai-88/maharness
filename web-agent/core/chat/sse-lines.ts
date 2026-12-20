/** SSE 字节流 → 行解码器：流式 UTF-8 解码、跨 chunk 行拼接，并在流结束时处理无尾随换行的最后一行。 */
export class SseLineDecoder {
  private buffer = '';
  private readonly decoder = new TextDecoder();

  push(chunk: Uint8Array): string[] {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    return lines;
  }

  /** 流结束：flush 多字节尾字节；若最后一行没有换行结尾，也作为一条完整行返回。 */
  finish(): string[] {
    this.buffer += this.decoder.decode();
    const tail = this.buffer;
    this.buffer = '';
    return tail.trim() ? [tail] : [];
  }
}
