// server/coding/errors.ts —— CodingSession 领域错误（带 HTTP 状态与稳定 code）。
export class CodingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CodingError';
  }
}
