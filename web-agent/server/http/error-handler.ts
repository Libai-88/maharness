import type { NextFunction, Request, Response } from 'express';

/** 兜底错误处理：未发响应头时返回 500；已发响应头（如流式响应中途失败）必须交回 Express 销毁连接，不能让请求悬挂。 */
export function requestErrorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  console.error('[server] 请求处理异常:', err instanceof Error ? err.message : err);
  if (res.headersSent) {
    next(err);
    return;
  }
  res.status(500).json({ error: '服务器内部错误' });
}
