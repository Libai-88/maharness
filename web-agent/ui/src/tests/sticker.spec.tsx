import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import AssistantAvatar from '../components/chat/AssistantAvatar';
import HeroSticker from '../components/HeroSticker';
import { STICKER_STORAGE_KEY, setStickerSrc } from '../sticker';

const CUSTOM = 'data:image/jpeg;base64,Zmlyc3Q=';
const OTHER = 'data:image/jpeg;base64,c2Vjb25k';

afterEach(() => {
  setStickerSrc(null);
});

describe('值班头像共享状态', () => {
  it('默认用品牌标记，换上自选贴纸后助手头像同步更新，恢复默认后一起还原', () => {
    const { rerender } = render(<AssistantAvatar />);
    expect(screen.getByTestId('assistant-avatar').getAttribute('data-sticker')).toBe('default');

    act(() => setStickerSrc(CUSTOM));
    rerender(<AssistantAvatar />);
    expect(screen.getByTestId('assistant-avatar').getAttribute('data-sticker')).toBe('custom');
    expect(localStorage.getItem(STICKER_STORAGE_KEY)).toBe(CUSTOM);

    act(() => setStickerSrc(null));
    rerender(<AssistantAvatar />);
    expect(screen.getByTestId('assistant-avatar').getAttribute('data-sticker')).toBe('default');
    expect(localStorage.getItem(STICKER_STORAGE_KEY)).toBeNull();
  });

  it('另一个标签页更新或清空贴纸时通过 storage 事件同步', () => {
    setStickerSrc(CUSTOM);
    render(<AssistantAvatar />);
    expect(screen.getByTestId('assistant-avatar').getAttribute('data-sticker')).toBe('custom');

    act(() => {
      localStorage.setItem(STICKER_STORAGE_KEY, OTHER);
      window.dispatchEvent(new StorageEvent('storage', { key: STICKER_STORAGE_KEY, newValue: OTHER }));
    });
    expect(screen.getByTestId('assistant-avatar').getAttribute('data-sticker')).toBe('custom');
    expect(localStorage.getItem(STICKER_STORAGE_KEY)).toBe(OTHER);

    act(() => {
      localStorage.removeItem(STICKER_STORAGE_KEY);
      window.dispatchEvent(new StorageEvent('storage', { key: STICKER_STORAGE_KEY, newValue: null }));
    });
    expect(screen.getByTestId('assistant-avatar').getAttribute('data-sticker')).toBe('default');
  });

  it('首页贴纸保持原结构与恢复默认按钮，点击后清空共享状态', () => {
    setStickerSrc(CUSTOM);
    render(<HeroSticker />);
    const sticker = screen.getByTestId('hero-sticker');
    expect(sticker.querySelector('img')?.getAttribute('src')).toBe(CUSTOM);
    act(() => screen.getByRole('button', { name: '恢复默认贴纸' }).click());
    expect(sticker.querySelector('img')?.getAttribute('src')).toBe('/brand/maharness-mark-192.png');
    expect(localStorage.getItem(STICKER_STORAGE_KEY)).toBeNull();
  });
});
