/**
 * RapidOCR ONNX 前后处理（纯 TS）：Det 归一化张量化、DB 连通域/外扩/行排序、
 * 四点透视裁剪、Cls 预处理与 CTC 贪心解码。算法对齐 RapidOCR（Apache-2.0）。
 */
import { dist, homographyFromQuad, minAreaRect, orderPointsClockwise, polygonMean, type Pt, type Quad, unclipQuad } from './ocr-geometry';

export interface OcrImage {
  width: number;
  height: number;
  /** 交错 RGB，取值 0..255（alpha 已预先与白色背景合成） */
  data: Float32Array;
}

export interface OcrBox {
  box: Quad;
  detScore: number;
}

export interface OcrLine {
  text: string;
  confidence: number;
  /** 四点框 [[x1,y1],[x2,y2],[x3,y3],[x4,y4]]（原图像素坐标） */
  box: Pt[];
  detScore: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** 双线性插值缩放（center 对齐，与 cv2.resize INTER_LINEAR 坐标映射一致）。 */
export function resizeBilinear(src: OcrImage, dw: number, dh: number): OcrImage {
  const { width: sw, height: sh, data } = src;
  const out = new Float32Array(dw * dh * 3);
  const rx = sw / dw;
  const ry = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy = clamp((y + 0.5) * ry - 0.5, 0, sh - 1);
    const y0 = Math.floor(sy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = sy - y0;
    for (let x = 0; x < dw; x++) {
      const sx = clamp((x + 0.5) * rx - 0.5, 0, sw - 1);
      const x0 = Math.floor(sx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = sx - x0;
      const o = (y * dw + x) * 3;
      for (let c = 0; c < 3; c++) {
        const top = data[(y0 * sw + x0) * 3 + c] * (1 - wx) + data[(y0 * sw + x1) * 3 + c] * wx;
        const bot = data[(y1 * sw + x0) * 3 + c] * (1 - wx) + data[(y1 * sw + x1) * 3 + c] * wx;
        out[o + c] = top * (1 - wy) + bot * wy;
      }
    }
  }
  return { width: dw, height: dh, data: out };
}

/** (v/255 - mean) / std 转 CHW planar NCHW 张量。 */
function planarChw(img: OcrImage): Float32Array {
  const { width: w, height: h, data } = img;
  const plane = w * h;
  const out = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    out[i] = (data[i * 3] / 255 - 0.5) / 0.5;
    out[plane + i] = (data[i * 3 + 1] / 255 - 0.5) / 0.5;
    out[2 * plane + i] = (data[i * 3 + 2] / 255 - 0.5) / 0.5;
  }
  return out;
}

/** Det 预处理：最长边限制到 32 倍数（PP-OCRv4 mobile 默认 736 max）。 */
export function preprocessDet(src: OcrImage, limitSideLen = 736): { tensor: Float32Array; width: number; height: number } {
  const ratio = Math.max(src.height, src.width) > limitSideLen ? limitSideLen / Math.max(src.height, src.width) : 1;
  const height = Math.max(32, Math.round((src.height * ratio) / 32) * 32);
  const width = Math.max(32, Math.round((src.width * ratio) / 32) * 32);
  const resized = resizeBilinear(src, width, height);
  return { tensor: planarChw(resized), width, height };
}

function dilate2x2(bin: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(bin.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!bin[y * width + x]) continue;
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          if (y + dy < height && x + dx < width) out[(y + dy) * width + x + dx] = 1;
        }
      }
    }
  }
  return out;
}

/** 4 邻接连通域收集（小连通域直接跳过以省内存）。 */
function components(mask: Uint8Array, width: number, height: number, maxCount: number): Pt[][] {
  const labels = new Int32Array(mask.length).fill(-1);
  const result: Pt[][] = [];
  for (let i = 0; i < mask.length && result.length < maxCount; i++) {
    if (!mask[i] || labels[i] >= 0) continue;
    const label = result.length;
    const pts: Pt[] = [];
    const stack = [i];
    labels[i] = label;
    while (stack.length) {
      const cur = stack.pop() as number;
      const cx = cur % width;
      const cy = (cur - cx) / width;
      pts.push([cx, cy]);
      const neighbors: Pt[] = [
        [cx - 1, cy],
        [cx + 1, cy],
        [cx, cy - 1],
        [cx, cy + 1],
      ];
      for (const [nx, ny] of neighbors) {
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          const ni = ny * width + nx;
          if (mask[ni] && labels[ni] < 0) {
            labels[ni] = label;
            stack.push(ni);
          }
        }
      }
    }
    result.push(pts);
  }
  return result;
}

/** 与 RapidOCR sorted_boxes 等价：相邻行顶 y 差 >=10 分行，行内按左 x 排序。 */
function sortBoxesReadingOrder(items: OcrBox[]): OcrBox[] {
  const sorted = items.slice().sort((a, b) => a.box[0][1] - b.box[0][1]);
  const lines: { y: number; items: OcrBox[] }[] = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (!last || item.box[0][1] - last.y >= 10) lines.push({ y: item.box[0][1], items: [item] });
    else last.items.push(item);
  }
  return lines.flatMap((line) => line.items.slice().sort((a, b) => a.box[0][0] - b.box[0][0]));
}

/** DB 后处理：thresh 二值化 + 2x2 膨胀 + 最小外接矩形 + 得分过滤 + unclip 1.6 外扩 + 坐标映射。 */
export function dbPostProcess(pred: Float32Array, mw: number, mh: number, oriW: number, oriH: number): OcrBox[] {
  const bin = new Uint8Array(mw * mh);
  for (let i = 0; i < bin.length; i++) bin[i] = pred[i] > 0.3 ? 1 : 0;
  const dilated = dilate2x2(bin, mw, mh);
  const blobs = components(dilated, mw, mh, 1000);
  const kept: OcrBox[] = [];
  for (const pts of blobs) {
    if (pts.length < 9) continue;
    const m1 = minAreaRect(pts);
    if (m1.side < 3) continue;
    const score = polygonMean(pred, mw, mh, m1.box);
    if (score < 0.5) continue;
    const m2 = minAreaRect(unclipQuad(m1.box, 1.6));
    if (m2.side < 5) continue;
    const mapped = m2.box.map(
      ([x, y]) => [clamp(Math.round((x / mw) * oriW), 0, oriW - 1), clamp(Math.round((y / mh) * oriH), 0, oriH - 1)] as Pt,
    );
    const box = orderPointsClockwise(mapped);
    if (dist(box[0], box[1]) <= 3 || dist(box[0], box[3]) <= 3) continue;
    kept.push({ box, detScore: Number(score.toFixed(4)) });
  }
  return sortBoxesReadingOrder(kept);
}

/** 四点透视裁剪文本行；竖长比 >=1.5 时旋转 90° 水平（对齐 get_rotate_crop_image）。 */
export function cropPerspective(img: OcrImage, quad: Pt[]): OcrImage {
  const cw = Math.max(1, Math.round(Math.max(dist(quad[0], quad[1]), dist(quad[2], quad[3]))));
  const ch = Math.max(1, Math.round(Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]))));
  const h = homographyFromQuad(
    [
      [0, 0],
      [cw, 0],
      [cw, ch],
      [0, ch],
    ],
    quad,
  );
  const rot90 = ch / cw >= 1.5;
  const outW = rot90 ? ch : cw;
  const outH = rot90 ? cw : ch;
  const out = new Float32Array(outW * outH * 3);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const u = rot90 ? y : x;
      const v = rot90 ? cw - 1 - x : y;
      const den = h[6] * u + h[7] * v + 1;
      const sx = clamp((h[0] * u + h[1] * v + h[2]) / den, 0, img.width - 1);
      const sy = clamp((h[3] * u + h[4] * v + h[5]) / den, 0, img.height - 1);
      sampleBilinearPixel(img, sx, sy, out, (y * outW + x) * 3);
    }
  }
  return { width: outW, height: outH, data: out };
}

function sampleBilinearPixel(img: OcrImage, sx: number, sy: number, out: Float32Array, o: number): void {
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = Math.min(img.width - 1, x0 + 1);
  const y1 = Math.min(img.height - 1, y0 + 1);
  const wx = sx - x0;
  const wy = sy - y0;
  for (let c = 0; c < 3; c++) {
    const top = img.data[(y0 * img.width + x0) * 3 + c] * (1 - wx) + img.data[(y0 * img.width + x1) * 3 + c] * wx;
    const bot = img.data[(y1 * img.width + x0) * 3 + c] * (1 - wx) + img.data[(y1 * img.width + x1) * 3 + c] * wx;
    out[o + c] = top * (1 - wy) + bot * wy;
  }
}

export function rotate180(img: OcrImage): OcrImage {
  const n = img.width * img.height;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const j = n - 1 - i;
    out[i * 3] = img.data[j * 3];
    out[i * 3 + 1] = img.data[j * 3 + 1];
    out[i * 3 + 2] = img.data[j * 3 + 2];
  }
  return { ...img, data: out };
}

/** Cls 预处理：[3,48,192] 单样本张量。 */
export function preprocessCls(img: OcrImage): Float32Array {
  return planarChw(resizeBilinear(img, 192, 48));
}

/** Rec 批处理：按 maxWhRatio 动态宽度、右侧补零对齐（PaddleOCR Parameter Alignment）。 */
export function preprocessRecBatch(imgs: OcrImage[]): { tensor: Float32Array; width: number; batch: number } {
  let maxWh = 320 / 48;
  for (const img of imgs) maxWh = Math.max(maxWh, img.width / img.height);
  const width = Math.ceil(48 * maxWh);
  const plane = 48 * width;
  const tensor = new Float32Array(imgs.length * 3 * plane);
  imgs.forEach((img, bi) => {
    const rw = Math.min(width, Math.ceil(48 * (img.width / img.height)));
    const resized = resizeBilinear(img, rw, 48);
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < rw; x++) {
        for (let ch = 0; ch < 3; ch++) {
          tensor[bi * 3 * plane + ch * plane + y * width + x] = (resized.data[(y * rw + x) * 3 + ch] / 255 - 0.5) / 0.5;
        }
      }
    }
  });
  return { tensor, width, batch: imgs.length };
}

/** CTC 贪心解码：index 0 为 blank，相邻去重，字符表已含末尾空格（共 6625）。 */
export function ctcDecode(
  preds: Float32Array,
  batch: number,
  timeSteps: number,
  vocab: number,
  chars: string[],
): { text: string; confidence: number }[] {
  const out: { text: string; confidence: number }[] = [];
  for (let b = 0; b < batch; b++) {
    let text = '';
    let prev = -1;
    let sum = 0;
    let count = 0;
    const base = b * timeSteps * vocab;
    for (let t = 0; t < timeSteps; t++) {
      const off = base + t * vocab;
      let best = 0;
      let bestVal = -1;
      for (let v = 0; v < vocab; v++) {
        const val = preds[off + v];
        if (val > bestVal) {
          bestVal = val;
          best = v;
        }
      }
      if (best !== 0 && best !== prev) {
        text += chars[best] ?? '';
        sum += bestVal;
        count++;
      }
      prev = best;
    }
    out.push({ text, confidence: count ? Number((sum / count).toFixed(4)) : 0 });
  }
  return out;
}

/** 从官方 ppocr_keys_v1.txt 构造 CTC 字符表：['blank', ...lines, ' ']（对齐 CTCLabelDecode.get_character）。 */
export function buildCtcCharacters(dictText: string): string[] {
  const lines = dictText.split('\n').map((line) => line.replace(/\r$/, ''));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return ['blank', ...lines, ' '];
}
