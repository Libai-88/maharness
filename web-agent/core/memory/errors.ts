export class MemoryRuntimeError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MemoryRuntimeError';
  }
}

export function memoryFail(status: number, code: string, message: string): MemoryRuntimeError {
  return new MemoryRuntimeError(status, code, message);
}
