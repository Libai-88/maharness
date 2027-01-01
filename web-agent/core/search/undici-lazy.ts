/** undici 体积较大（>1MB）：独立按需加载，避免联网搜索模块被启动期加载时拖慢服务/桌面端冷启动。 */
import { createRequire } from 'node:module';
import type { Response as UndiciResponse } from 'undici';

type Undici = typeof import('undici');
let undiciModule: Undici | undefined;

export type { UndiciResponse };

export function loadUndici(): Undici {
  if (!undiciModule) undiciModule = createRequire(import.meta.url)('undici') as Undici;
  return undiciModule;
}

export function undiciFetch(input: Parameters<Undici['fetch']>[0], init?: Parameters<Undici['fetch']>[1]): ReturnType<Undici['fetch']> {
  return loadUndici().fetch(input, init);
}
