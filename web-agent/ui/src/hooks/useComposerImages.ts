import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { shrinkImageDataUrl } from './composer-image-resize';

/** 与后端 server/run/images.ts 对齐：单条消息最多 4 张、编码后单张约 3 MB、仅 png/jpeg/webp/gif。 */
export const MAX_COMPOSER_IMAGES = 4;
export const MAX_COMPOSER_IMAGE_BYTES = 3_000_000;
export const MAX_COMPOSER_IMAGE_SOURCE_BYTES = 20_000_000;
export const MAX_COMPOSER_IMAGE_URL_LENGTH = 4_000_000;
const SUPPORTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** 选择、粘贴或拖入的图片能否作为对话图片发送；返回拒绝原因，合法时返回 null。 */
export function imageFileProblem(file: Pick<File, 'name' | 'type' | 'size'>): string | null {
  if (!SUPPORTED_IMAGE_TYPES.has(file.type)) return `${file.name} 不是支持的图片格式（png/jpeg/webp/gif）`;
  if (file.size > MAX_COMPOSER_IMAGE_SOURCE_BYTES) return `${file.name} 超过 20 MB，无法附加`;
  return null;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

/** 对话图片草稿：选中的图片先留在本地，发送时作为 data URL 随消息提交。 */
export function useComposerImages(sessionKey: string | undefined) {
  const [images, setImages] = useState<string[]>([]);
  const imagesRef = useRef<string[]>([]);
  const commit = useCallback((next: string[]) => {
    imagesRef.current = next;
    setImages(next);
  }, []);
  const resetImages = useCallback(() => commit([]), [commit]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换会话时清空未发送的图片
  useEffect(() => {
    resetImages();
  }, [sessionKey, resetImages]);
  const addImages = useCallback(
    async (files: File[]) => {
      const accepted: string[] = [];
      for (const file of files) {
        const problem = imageFileProblem(file);
        if (problem) {
          toast.error(problem);
          continue;
        }
        try {
          const dataUrl = await readAsDataUrl(file);
          let acceptedUrl: string | null = dataUrl;
          if (dataUrl.length > MAX_COMPOSER_IMAGE_URL_LENGTH) {
            acceptedUrl = file.type === 'image/gif' ? null : await shrinkImageDataUrl(dataUrl, MAX_COMPOSER_IMAGE_URL_LENGTH);
          }
          if (!acceptedUrl) {
            toast.error(`${file.name} 超过单张 3 MB 上限，压缩后仍无法发送`);
            continue;
          }
          accepted.push(acceptedUrl);
        } catch (error) {
          toast.error(`${file.name} 读取失败`, { description: error instanceof Error ? error.message : String(error) });
        }
      }
      if (!accepted.length) return;
      const room = Math.max(0, MAX_COMPOSER_IMAGES - imagesRef.current.length);
      if (accepted.length > room) toast.error(`单条消息最多附带 ${MAX_COMPOSER_IMAGES} 张图片`);
      if (room > 0) commit([...imagesRef.current, ...accepted.slice(0, room)]);
    },
    [commit],
  );
  const removeImage = useCallback((index: number) => commit(imagesRef.current.filter((_, at) => at !== index)), [commit]);
  return { images, addImages, removeImage, resetImages };
}
