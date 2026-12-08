/** server/usecases/provider-price.ts —— Provider 与模型画像共用的价格入参校验 */
import { UsecaseError } from './error';

/** 价格入参：未传/空白表示清空；其余必须是非负有限数字。 */
export function priceOf(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  if (typeof value !== 'number' && typeof value !== 'string') throw new UsecaseError(400, `${label}必须是非负数字`);
  const price = Number(value);
  if (!Number.isFinite(price) || price < 0) throw new UsecaseError(400, `${label}必须是非负数字`);
  return price;
}
