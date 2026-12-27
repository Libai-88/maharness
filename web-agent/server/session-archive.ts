// server/session-archive.ts —— 会话含图 ZIP 归档导出（零外部依赖：Store 模式 ZIP + CRC32，对标 ChatGPT 导出 zip 含 images/ 目录）。
import { Buffer } from 'node:buffer';

export interface ZipEntryInput {
  name: string;
  data: Buffer;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(now = new Date()): { time: number; date: number } {
  const year = Math.max(1980, now.getFullYear());
  const date = ((year - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  return { time, date };
}

/** 生成标准 Store-only ZIP（UTF-8 文件名标志位 0x0800），可直接用资源管理器/Expand-Archive 解压。 */
export function createStoreZip(entries: ZipEntryInput[]): Buffer {
  const chunks: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const { time, date } = dosDateTime();
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + entry.data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** 把消息里的 data:image/*;base64 图片提取为归档资产，返回文件名到二进制的映射与正文 Markdown 图片链接映射。 */
export function extractImageAssets(imagesList: Array<string[] | undefined>): {
  assets: ZipEntryInput[];
  linkBySource: Map<string, string>;
} {
  const assets: ZipEntryInput[] = [];
  const linkBySource = new Map<string, string>();
  let seq = 0;
  for (const images of imagesList) {
    for (const src of images ?? []) {
      if (linkBySource.has(src)) continue;
      const match = /^data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(src.trim());
      if (!match) {
        linkBySource.set(src, src);
        continue;
      }
      seq += 1;
      const ext = EXT_BY_MIME[match[1].toLowerCase()] ?? 'bin';
      const filename = `images/image-${String(seq).padStart(3, '0')}.${ext}`;
      assets.push({ name: filename, data: Buffer.from(match[2].replace(/\s+/g, ''), 'base64') });
      linkBySource.set(src, filename);
    }
  }
  return { assets, linkBySource };
}

export function imageMarkdownLines(_src: string, link: string, isDataAsset: boolean): string[] {
  if (isDataAsset) return [`![图片](${link})`, ''];
  if (/^https?:\/\//i.test(link) || link.startsWith('data:')) {
    return [`> 附图片（外部/内联引用）：${link.length > 120 ? `${link.slice(0, 80)}…` : link}`, ''];
  }
  return [`![图片](<${link}>)`, ''];
}
