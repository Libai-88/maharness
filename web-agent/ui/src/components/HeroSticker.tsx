// ui/src/components/HeroSticker.tsx —— 首页贴纸 · 可换图的趣味功能
// 点击图片即可从本地挑选一张图片替换；经 canvas 等比缩小（≤640px）后存 localStorage，
// 持久化到下次访问；右上「恢复默认」回到出厂图片。
import { useRef, useState } from 'react';
import { Camera, RotateCcw } from 'lucide-react';
import { BRAND_MARK_SRC } from '@/brand/BrandMark';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

const STORAGE_KEY = 'maharness-sticker';
const DEFAULT_SRC = BRAND_MARK_SRC;
const MAX_EDGE = 640;

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY) || null;
  } catch {
    return null;
  }
}
function writeStored(v: string) {
  try {
    localStorage.setItem(STORAGE_KEY, v);
  } catch {
    /* 忽略写满等异常 */
  }
}
function clearStored() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* 忽略 */
  }
}

/** 等比缩小并压缩图片（避免 localStorage 超限），返回 dataURL */
async function shrink(file: File, max = MAX_EDGE): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('图片读取失败'));
      element.src = url;
    });
    const scale = Math.min(1, max / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('画布不可用');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function StickerPhoto({
  src,
  busy,
  custom,
  onPick,
  onReset,
  children,
}: {
  src: string | null;
  busy: boolean;
  custom: boolean;
  onPick: () => void;
  onReset: () => void;
  children: React.ReactNode;
}) {
  return (
    <figure
      data-testid="hero-sticker"
      className="relative w-20 shrink-0 rotate-2 transition-transform hover:rotate-0 motion-reduce:transition-none motion-reduce:hover:rotate-2 sm:w-24"
    >
      <div className="rounded-[1.55rem] border border-border/60 bg-card p-1.5 shadow-[0_18px_38px_-26px_rgb(75_55_32_/_0.55),0_1px_2px_rgb(20_20_18_/_0.05)] ring-1 ring-foreground/[0.03]">
        <button
          type="button"
          onClick={onPick}
          disabled={busy}
          title="点击换一张图片"
          aria-label="更换首页贴纸照片"
          className="group relative block aspect-square w-full overflow-hidden rounded-[1.15rem] bg-card text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-wait"
        >
          <img
            src={src ?? DEFAULT_SRC}
            alt="maharness 品牌贴纸"
            className={cn('size-full', custom ? 'object-cover' : 'object-contain p-2.5')}
          />
          <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 bg-foreground/75 p-1 text-[10px] text-background opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
            {busy ? (
              <>
                <Spinner className="size-3" />
                处理中…
              </>
            ) : (
              <>
                换一张 <Camera size={11} />
              </>
            )}
          </span>
        </button>
      </div>
      <figcaption className="mt-1 text-center font-hand text-[10px] leading-4 tracking-[0.08em] text-muted-foreground">今日值班</figcaption>
      {custom && (
        <button
          type="button"
          onClick={onReset}
          title="恢复默认"
          aria-label="恢复默认贴纸"
          className="absolute -top-2 -right-2 flex size-6 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-xs transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
        >
          <RotateCcw size={12} />
        </button>
      )}
      {children}
    </figure>
  );
}

export default function HeroSticker() {
  const [src, setSrc] = useState<string | null>(readStored);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const custom = !!src && src !== DEFAULT_SRC;

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f?.type.startsWith('image/')) return;
    setBusy(true);
    try {
      const small = await shrink(f);
      setSrc(small);
      writeStored(small);
    } catch {
      /* 读取失败静默 */
    }
    setBusy(false);
  };

  return (
    <>
      <StickerPhoto
        src={src}
        busy={busy}
        custom={custom}
        onPick={() => fileRef.current?.click()}
        onReset={() => {
          setSrc(null);
          clearStored();
        }}
      >
        <input ref={fileRef} type="file" accept="image/*" onChange={onFile} hidden />
      </StickerPhoto>
    </>
  );
}
