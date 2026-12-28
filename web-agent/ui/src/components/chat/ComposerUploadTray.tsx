import { UploadTray } from '@/lib/upload-tile/UploadTray';
import type { ChatComposerController } from '../../hooks/useChatComposer';

/**
 * 聊天输入框的附件上传托盘（LeiBox upload-tile · MIT）。
 * 只在有真实上传任务时懒加载出现；每块瓦片的进度来自 XHR 字节进度，点击可取消。
 */
export default function ComposerUploadTray({ composer }: { composer: ChatComposerController }) {
  const files = composer.uploads.map(({ id, name, size }) => ({ id, name, size }));
  return (
    <UploadTray
      className="chat-upload-tray"
      files={files}
      upload={composer.runUpload}
      size={56}
      gap={2}
      locale="zh"
      onDone={composer.scheduleTileRemoval}
      onRemove={composer.removeUpload}
    />
  );
}
