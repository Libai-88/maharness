/** 个人事项/工作台接口错误类型。 */
export class ItemError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ItemError';
  }
}

export function isItemError(error: unknown): error is ItemError {
  const value = error as Partial<ItemError> | null;
  const status = value?.status ?? 0;
  return (
    !!value &&
    value.name === 'ItemError' &&
    Number.isInteger(status) &&
    status >= 400 &&
    status < 600 &&
    typeof value.code === 'string' &&
    typeof value.message === 'string'
  );
}

export const fail = (code: string, message: string, status = 400): never => {
  throw new ItemError(status, code, message);
};
