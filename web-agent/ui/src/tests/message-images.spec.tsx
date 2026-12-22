import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UserMessage } from '../components/chat/message';
import type { ChatMessage } from '../types';

const IMAGE = 'data:image/png;base64,AAAA';

describe('用户消息图片', () => {
  it('点击缩略图打开放大预览', () => {
    const message: ChatMessage = { id: 'u1', role: 'user', content: '看看图', images: [IMAGE], ts: 1 };
    render(<UserMessage message={message} canResend={false} onResend={() => undefined} />);
    expect(screen.getByAltText('消息图片 1')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('查看图片 1'));
    expect(screen.getByAltText('图片预览')).toBeTruthy();
  });

  it('纯图片消息重试时保留图片', () => {
    const onResend = vi.fn();
    const message: ChatMessage = { id: 'u1', role: 'user', content: '', images: [IMAGE], ts: 1 };
    render(<UserMessage message={message} canResend onResend={onResend} />);
    fireEvent.click(screen.getByLabelText('重试这条消息'));
    expect(onResend).toHaveBeenCalledWith('', undefined, [IMAGE]);
  });
});
