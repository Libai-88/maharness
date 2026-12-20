/** 按依赖逆序释放资源，重复关闭共享同一次完成结果。 */
export class ServerLifecycle {
  private readonly disposers: (() => void | Promise<void>)[] = [];
  private closing?: Promise<void>;

  get isClosing(): boolean {
    return this.closing !== undefined;
  }

  defer(dispose: () => void | Promise<void>): void {
    if (this.closing) throw new Error('Server lifecycle is closing');
    this.disposers.push(dispose);
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(() => this.dispose());
    return this.closing;
  }

  private async dispose(): Promise<void> {
    const errors: unknown[] = [];
    for (const dispose of this.disposers.reverse()) {
      try {
        await dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    this.disposers.length = 0;
    if (errors.length) throw new AggregateError(errors, 'Server resource cleanup failed');
  }
}
