import { describe, expect, it } from 'vitest';
import { buildChatTimeline, type ChatTurn } from '../chat/model';
import { buildSessionOutline } from '../chat/outline';
import { fitImageSize } from '../hooks/composer-image-resize';
import {
  imageFileProblem,
  MAX_COMPOSER_IMAGE_BYTES,
  MAX_COMPOSER_IMAGES,
  MAX_COMPOSER_IMAGE_SOURCE_BYTES,
} from '../hooks/useComposerImages';
import { replayMessages } from '../replay';

describe('对话图片输入', () => {
  it('校验图片格式与硬上限，大文件交由压缩处理', () => {
    expect(imageFileProblem({ name: 'a.png', type: 'image/png', size: 1024 })).toBeNull();
    expect(imageFileProblem({ name: 'b.webp', type: 'image/webp', size: MAX_COMPOSER_IMAGE_BYTES })).toBeNull();
    expect(imageFileProblem({ name: 'big.jpg', type: 'image/jpeg', size: 6_000_000 })).toBeNull();
    expect(imageFileProblem({ name: 'huge.jpg', type: 'image/jpeg', size: MAX_COMPOSER_IMAGE_SOURCE_BYTES + 1 })).toContain('超过 20 MB');
    expect(imageFileProblem({ name: 'c.svg', type: 'image/svg+xml', size: 1024 })).toContain('不是支持的图片格式');
    expect(MAX_COMPOSER_IMAGES).toBe(4);
  });

  it('大图压缩按最大边长等比缩放且不放大原图', () => {
    expect(fitImageSize(4000, 1000, 2048)).toEqual({ width: 2048, height: 512 });
    expect(fitImageSize(1000, 3000, 2048)).toEqual({ width: 683, height: 2048 });
    expect(fitImageSize(800, 600, 2048)).toEqual({ width: 800, height: 600 });
  });

  it('历史回放把用户消息的图片保留到时间线', () => {
    const images = ['data:image/png;base64,AAAA', 'data:image/jpeg;base64,BBBB'];
    const replayed = replayMessages([
      {
        id: 'u1',
        sessionId: 's1',
        role: 'user',
        content: '看看这两张图',
        images,
        createdAt: 100,
      },
      { id: 'a1', sessionId: 's1', role: 'assistant', content: '看完了', createdAt: 200 },
    ]);
    const user = replayed.find((message) => message.role === 'user');
    expect(user?.images).toEqual(images);
    const timeline = buildChatTimeline(replayed);
    const turn = timeline.find((item): item is ChatTurn => item.kind === 'turn');
    expect(turn?.user?.images).toEqual(images);
  });

  it('纯图片消息在大纲中显示为图片消息而不是空白或时间', () => {
    const images = ['data:image/png;base64,AAAA'];
    const timeline = buildChatTimeline(
      replayMessages([
        { id: 'u1', sessionId: 's1', role: 'user', content: '', images, createdAt: 100 },
        { id: 'a1', sessionId: 's1', role: 'assistant', content: '收到图片', createdAt: 200 },
      ]),
    );
    expect(buildSessionOutline(timeline)[0]?.title).toBe('图片消息');
  });
});
