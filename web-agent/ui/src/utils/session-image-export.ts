// ui/src/utils/session-image-export.ts —— 会话分享长图导出（纯 Canvas 2D 绘制，多页自动分页，零新增依赖）。
import type { Session } from '../generated/contracts';

export interface ShareMessage {
  id: string;
  role: string;
  content: string;
  images?: string[];
}

export interface TextLineBlock {
  kind: 'text';
  role: 'user' | 'assistant';
  text: string;
  isFirstOfMessage: boolean;
}

export interface ImageBlock {
  kind: 'image';
  role: 'user' | 'assistant';
  src: string;
  isFirstOfMessage: boolean;
}

export type ShareBlock = TextLineBlock | ImageBlock;

const PAGE_WIDTH = 1200;
const PADDING = 64;
const BUBBLE_WIDTH = 940;
const BUBBLE_INNER_WIDTH = BUBBLE_WIDTH - 64;
const FONT_SIZE = 22;
const LINE_HEIGHT = 32;
const MAX_CONTENT_HEIGHT = 11800;

export function wrapText(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const out: string[] = [];
  for (const rawPara of (text || '').split('\n')) {
    if (!rawPara) {
      out.push('');
      continue;
    }
    let line = '';
    let width = 0;
    for (const ch of rawPara) {
      const w = measure(ch);
      if (line && width + w > maxWidth) {
        out.push(line);
        line = ch;
        width = w;
      } else {
        line += ch;
        width += w;
      }
    }
    if (line) out.push(line);
  }
  return out.length ? out : [''];
}

function blockHeight(b: ShareBlock): number {
  return (b.kind === 'image' ? 380 : LINE_HEIGHT) + (b.isFirstOfMessage ? 44 : 0);
}

/** 把消息流展平为原子行/图片块并贪心装页，避免气泡跨页截断字符。 */
export function paginateShareBlocks(
  messages: ShareMessage[],
  measure: (s: string) => number,
  maxContentHeight = MAX_CONTENT_HEIGHT,
): ShareBlock[][] {
  const pages: ShareBlock[][] = [];
  let current: ShareBlock[] = [];
  let used = 0;
  const push = (block: ShareBlock) => {
    const h = blockHeight(block);
    if (current.length && used + h > maxContentHeight) {
      pages.push(current);
      current = [];
      used = 0;
    }
    current.push(block);
    used += h;
  };
  for (const m of messages) {
    const role: 'user' | 'assistant' = m.role === 'user' ? 'user' : 'assistant';
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const lines = wrapText(m.content, BUBBLE_INNER_WIDTH, measure);
    let first = true;
    for (const text of lines) {
      push({ kind: 'text', role, text, isFirstOfMessage: first });
      first = false;
    }
    for (const src of m.images ?? []) push({ kind: 'image', role, src, isFirstOfMessage: first });
  }
  if (current.length) pages.push(current);
  return pages;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    if (/^https?:\/\//i.test(src)) img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function drawHeader(ctx: CanvasRenderingContext2D, session: Session, page: number, total: number, dark: boolean): number {
  ctx.fillStyle = dark ? '#f8fafc' : '#0f172a';
  ctx.font = '600 30px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillText((session.title || '会话分享').slice(0, 40), PADDING, 78);
  ctx.fillStyle = dark ? '#94a3b8' : '#64748b';
  ctx.font = '18px system-ui, sans-serif';
  ctx.fillText(`${session.provider || ''}/${session.model || ''} · 第 ${page}/${total} 页 · 由 maharness 导出`, PADDING, 110);
  return 150;
}

async function drawBlocks(ctx: CanvasRenderingContext2D, blocks: ShareBlock[], startY: number, dark: boolean): Promise<number> {
  let y = startY;
  for (const b of blocks) {
    const color = b.role === 'user' ? (dark ? '#1e293b' : '#e2e8f0') : dark ? '#172033' : '#ffffff';
    const h = blockHeight(b) + 12;
    const x = b.role === 'user' ? PAGE_WIDTH - PADDING - BUBBLE_WIDTH : PADDING;
    ctx.fillStyle = color;
    roundRect(ctx, x, y, BUBBLE_WIDTH, h, 16);
    let ty = y + 24;
    if (b.isFirstOfMessage) {
      ctx.fillStyle = b.role === 'user' ? '#2563eb' : dark ? '#38bdf8' : '#0284c7';
      ctx.font = '600 17px system-ui, sans-serif';
      ctx.fillText(b.role === 'user' ? '你' : 'maharness 助手', x + 28, ty + 16);
      ty += 40;
    }
    if (b.kind === 'text') {
      ctx.fillStyle = dark ? '#e2e8f0' : '#1e293b';
      ctx.font = `${FONT_SIZE}px system-ui, sans-serif`;
      ctx.fillText(b.text, x + 28, ty + 22);
    } else {
      const img = await loadImage(b.src);
      ctx.fillStyle = dark ? '#334155' : '#cbd5e1';
      roundRect(ctx, x + 28, ty, 340, 360, 10);
      if (img) {
        const ratio = Math.min(340 / img.width, 360 / img.height);
        ctx.drawImage(img, x + 28, ty, img.width * ratio, img.height * ratio);
      }
    }
    y += h;
  }
  return y;
}

function downloadBlob(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

/** 把会话渲染为 PNG 分享图（超过单页像素上限自动拆为多页 PNG 下载），返回下载页数。 */
export async function exportSessionShareImages(session: Session, messages: ShareMessage[]): Promise<number> {
  const dark = document.documentElement.classList.contains('dark');
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_WIDTH;
  canvas.height = 1600;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持 Canvas 绘制');
  ctx.font = `${FONT_SIZE}px system-ui, sans-serif`;
  const pages = paginateShareBlocks(
    messages.filter((m) => m.content || m.images?.length),
    (s) => ctx.measureText(s).width,
  );
  if (!pages.length) throw new Error('当前会话没有可导出的对话内容');
  const safeId = session.id.replace(/[^A-Za-z0-9_-]/g, '_');
  for (let i = 0; i < pages.length; i++) {
    canvas.height = MAX_CONTENT_HEIGHT + 280;
    ctx.fillStyle = dark ? '#0b1120' : '#f8fafc';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const startY = drawHeader(ctx, session, i + 1, pages.length, dark);
    const endY = await drawBlocks(ctx, pages[i], startY, dark);
    canvas.height = Math.max(900, Math.ceil(endY + 80));
    ctx.fillStyle = dark ? '#0b1120' : '#f8fafc';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    drawHeader(ctx, session, i + 1, pages.length, dark);
    await drawBlocks(ctx, pages[i], startY, dark);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('生成 PNG 图片失败');
    downloadBlob(blob, `session-${safeId}-page${i + 1}.png`);
    if (i + 1 < pages.length) await new Promise((r) => setTimeout(r, 350));
  }
  return pages.length;
}
