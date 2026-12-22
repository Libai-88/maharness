import { createHash } from 'node:crypto';

import type { LLMMessage, Message } from '../../kernel/types';
import { RunError } from '../run-types';

/** 单条用户消息最多附带的图片数（与前端草稿上限一致）。 */
export const MAX_MESSAGE_IMAGES = 4;
/** 单张图片 data URL 的长度上限（约 3 MB 原图），与前端校验保持同量级。 */
export const MAX_IMAGE_DATA_URL_LENGTH = 4_000_000;
/** 历史上下文里最多延续最近几条带图用户消息，避免每轮重传全部旧图。 */
export const MAX_HISTORY_IMAGE_MESSAGES = 2;
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

/** 校验用户消息附带的图片 data URL；非法输入拒绝创建，避免坏数据进入存储与模型请求。 */
export function requireValidImages(images: unknown): void {
  if (images === undefined) return;
  if (!Array.isArray(images) || images.length > MAX_MESSAGE_IMAGES)
    throw new RunError(400, 'INVALID_IMAGES', `图片最多附带 ${MAX_MESSAGE_IMAGES} 张`);
  if (images.some((image) => typeof image !== 'string' || image.length > MAX_IMAGE_DATA_URL_LENGTH || !IMAGE_DATA_URL.test(image)))
    throw new RunError(400, 'INVALID_IMAGES', '图片必须是 png/jpeg/webp/gif 的 base64 data URL，且单张不超过约 3 MB');
}

/** 幂等指纹只纳入图片摘要，避免把整段 base64 反复拼进指纹原文。 */
export function imageFingerprints(images: string[] | undefined): string[] | undefined {
  if (!images?.length) return undefined;
  return images.map((image) => createHash('sha256').update(image).digest('hex'));
}

/** 历史消息 → 模型历史：只保留最近少量带图用户消息的像素，其余按纯文本回放。 */
export function storedHistoryMessages(messages: Message[]): LLMMessage[] {
  const keep = new Map<string, string[]>();
  for (let index = messages.length - 1; index >= 0 && keep.size < MAX_HISTORY_IMAGE_MESSAGES; index--) {
    const message = messages[index];
    if (message.role === 'user' && message.images?.length) keep.set(message.id, message.images);
  }
  return messages
    .filter((message) => message.role === 'user' || (message.role === 'assistant' && !message.toolCalls?.length))
    .map((message) => {
      const images = keep.get(message.id);
      return { role: message.role, content: message.content, ...(images ? { images } : {}) };
    });
}
