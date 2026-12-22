import type { ClipboardEvent, DragEvent } from 'react';
import type { ChatComposerController } from '../../hooks/useChatComposer';

/** 发送区拖入：图片进入对话图片草稿，其余文件走资料附件。 */
export function handleComposerDrop(composer: ChatComposerController, event: DragEvent<HTMLFormElement>): void {
  const files = Array.from(event.dataTransfer.files);
  if (!files.length) return;
  event.preventDefault();
  const imageFiles = files.filter((file) => file.type.startsWith('image/'));
  const otherFiles = files.filter((file) => !file.type.startsWith('image/'));
  if (imageFiles.length) void composer.addImages(imageFiles);
  if (otherFiles.length) void composer.uploadFiles(otherFiles);
}

/** 输入框粘贴：剪贴板里的图片进入对话图片草稿，普通文字照常粘贴。 */
export function handleComposerPaste(composer: ChatComposerController, event: ClipboardEvent<HTMLTextAreaElement>): void {
  const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/'));
  if (!files.length) return;
  event.preventDefault();
  void composer.addImages(files);
}
