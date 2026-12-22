import { describe, expect, it } from 'vitest';
import { buildChatTimeline, type ChatTurn } from '../chat/model';
import { imageFileProblem, MAX_COMPOSER_IMAGE_BYTES, MAX_COMPOSER_IMAGES } from '../hooks/useComposerImages';
import { replayMessages } from '../replay';

describe('对话图片输入', () => {
  it('校验图片格式与体积，合法图片返回 null', () => {
    expect(imageFileProblem({ name: 'a.png', type: 'image/png', size: 1024 })).toBeNull();
    expect(imageFileProblem({ name: 'b.webp', type: 'image/webp', size: MAX_COMPOSER_IMAGE_BYTES })).toBeNull();
    expect(imageFileProblem({ name: 'c.svg', type: 'image/svg+xml', size: 1024 })).toContain('不是支持的图片格式');
    expect(imageFileProblem({ name: 'd.jpg', type: 'image/jpeg', size: MAX_COMPOSER_IMAGE_BYTES + 1 })).toContain('超过单张 3 MB 上限');
    expect(MAX_COMPOSER_IMAGES).toBe(4);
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
});
