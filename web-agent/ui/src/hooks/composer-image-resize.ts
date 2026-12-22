export interface ImageSize {
  width: number;
  height: number;
}

/** 按最大边长等比缩放后的像素尺寸；不超过上限时保持原尺寸。 */
export function fitImageSize(width: number, height: number, maxDimension: number): ImageSize {
  const longest = Math.max(width, height);
  if (!Number.isFinite(longest) || longest <= maxDimension) return { width, height };
  const scale = maxDimension / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = dataUrl;
  });
}

/** 把超限图片按最大边长与 JPEG 质量压到 data URL 长度上限内；失败返回 null。 */
export async function shrinkImageDataUrl(dataUrl: string, maxLength: number, maxDimension = 2048): Promise<string | null> {
  try {
    const image = await loadImage(dataUrl);
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) return null;
    for (const dimension of [maxDimension, Math.round(maxDimension * 0.7), Math.round(maxDimension * 0.45)]) {
      const size = fitImageSize(image.naturalWidth, image.naturalHeight, dimension);
      canvas.width = size.width;
      canvas.height = size.height;
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, size.width, size.height);
      context.drawImage(image, 0, 0, size.width, size.height);
      for (const quality of [0.86, 0.72]) {
        const compact = canvas.toDataURL('image/jpeg', quality);
        if (compact.length <= maxLength) return compact;
      }
    }
    return null;
  } catch {
    return null;
  }
}
