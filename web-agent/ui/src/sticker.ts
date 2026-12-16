// ui/src/sticker.ts —— 值班贴纸/助手头像的共享状态
// 首页贴纸与会话页助手头像读同一份 localStorage（键名仍为 maharness-sticker），
// 同页改图、恢复默认或其他标签页变更时通过订阅同步，不引入新的依赖。
import { useSyncExternalStore } from 'react';

export const STICKER_STORAGE_KEY = 'maharness-sticker';

type Listener = () => void;
const listeners = new Set<Listener>();
let cached: string | null | undefined;

function readStorage(): string | null {
  try {
    return localStorage.getItem(STICKER_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

function snapshot(): string | null {
  if (cached === undefined) cached = readStorage();
  return cached;
}

function emit() {
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key !== null && event.key !== STICKER_STORAGE_KEY) return;
  cached = readStorage();
  emit();
}

export function getStickerSrc(): string | null {
  return snapshot();
}

export function setStickerSrc(src: string | null): void {
  cached = src;
  try {
    if (src) localStorage.setItem(STICKER_STORAGE_KEY, src);
    else localStorage.removeItem(STICKER_STORAGE_KEY);
  } catch {
    /* 忽略写满等异常；当前页仍使用内存中的选择 */
  }
  emit();
}

export function subscribeSticker(listener: Listener): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

export function useStickerSrc(): string | null {
  return useSyncExternalStore(subscribeSticker, getStickerSrc, () => null);
}
