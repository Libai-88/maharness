/**
 * 内置 RapidOCR 推理引擎（仅在独立 fork 子进程中加载与运行）：
 * onnxruntime-node（CPU，限制线程数预留系统余量）+ @napi-rs/canvas 图像解码
 * + pdf-parse getScreenshot 无外部命令 PDF 页面栅格化。
 */
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InferenceSession, Tensor } from 'onnxruntime-node';
import {
  buildCtcCharacters,
  cropPerspective,
  ctcDecode,
  dbPostProcess,
  type OcrImage,
  type OcrLine,
  preprocessCls,
  preprocessDet,
  preprocessRecBatch,
  rotate180,
} from './ocr-image';

const require = createRequire(import.meta.url);

interface OrtModule {
  InferenceSession: typeof import('onnxruntime-node').InferenceSession;
  Tensor: typeof Tensor;
}

interface CanvasModule {
  createCanvas(
    width: number,
    height: number,
  ): {
    getContext(type: '2d'): {
      fillStyle: string | unknown;
      fillRect(x: number, y: number, w: number, h: number): void;
      drawImage(img: unknown, x: number, y: number): void;
      getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
    };
  };
  loadImage(source: Buffer): Promise<{ width: number; height: number }>;
}

export interface OcrImageResult {
  text: string;
  lines: OcrLine[];
  width: number;
  height: number;
  elapsedMs: number;
}

export interface OcrPdfPageResult {
  page: number;
  text: string;
  lines: OcrLine[];
}

export interface OcrPdfResult {
  pages: OcrPdfPageResult[];
  text: string;
  rendered: number;
  totalPages: number;
  elapsedMs: number;
}

const MAX_IMAGE_PIXELS = 50_000_000;
const MAX_DET_BOXES = 200;
const MIN_CONFIDENCE = 0.35;
const CLS_BATCH = 12;
const REC_BATCH = 6;

function toRgbFloat(canvasData: Uint8ClampedArray, pixels: number): Float32Array {
  const rgb = new Float32Array(pixels * 3);
  for (let i = 0; i < pixels; i++) {
    const alpha = canvasData[i * 4 + 3] / 255;
    const inv = 1 - alpha;
    rgb[i * 3] = canvasData[i * 4] * alpha + 255 * inv;
    rgb[i * 3 + 1] = canvasData[i * 4 + 1] * alpha + 255 * inv;
    rgb[i * 3 + 2] = canvasData[i * 4 + 2] * alpha + 255 * inv;
  }
  return rgb;
}

/** 单实例常驻模型缓存：加载一次后供后续多次图片/PDF OCR 复用。 */
export class BuiltinOcrEngine {
  private det?: InferenceSession;
  private cls?: InferenceSession;
  private rec?: InferenceSession;
  private characters?: string[];

  constructor(private readonly modelDir: string) {}

  private async sessions(): Promise<{ det: InferenceSession; cls: InferenceSession; rec: InferenceSession; characters: string[] }> {
    if (this.det && this.cls && this.rec && this.characters) {
      return { det: this.det, cls: this.cls, rec: this.rec, characters: this.characters };
    }
    const ort = require('onnxruntime-node') as OrtModule;
    const opts = {
      intraOpNumThreads: 2,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all' as const,
    };
    const [det, cls, rec, dictText] = await Promise.all([
      ort.InferenceSession.create(join(this.modelDir, 'ch_PP-OCRv4_det_mobile.onnx'), opts),
      ort.InferenceSession.create(join(this.modelDir, 'ch_ppocr_mobile_v2.0_cls_mobile.onnx'), opts),
      ort.InferenceSession.create(join(this.modelDir, 'ch_PP-OCRv4_rec_mobile.onnx'), opts),
      readFile(join(this.modelDir, 'ppocr_keys_v1.txt'), 'utf8'),
    ]);
    this.det = det;
    this.cls = cls;
    this.rec = rec;
    this.characters = buildCtcCharacters(dictText);
    return { det, cls, rec, characters: this.characters };
  }

  private async decodeImage(bytes: Uint8Array): Promise<OcrImage> {
    const { createCanvas, loadImage } = require('@napi-rs/canvas') as CanvasModule;
    const img = await loadImage(Buffer.from(bytes)).catch(() => {
      throw new Error('图片解码失败：请提供有效的 PNG/JPG/WebP/BMP 图片');
    });
    const pixels = img.width * img.height;
    if (pixels > MAX_IMAGE_PIXELS) throw new Error(`图片像素过大（${pixels} > ${MAX_IMAGE_PIXELS}），请先压缩图片`);
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, img.width, img.height);
    ctx.drawImage(img, 0, 0);
    const rgba = ctx.getImageData(0, 0, img.width, img.height).data;
    return { width: img.width, height: img.height, data: toRgbFloat(rgba, pixels) };
  }

  private async runCls(crops: OcrImage[], cls: InferenceSession, ort: OrtModule): Promise<OcrImage[]> {
    const out = crops.slice();
    for (let beg = 0; beg < crops.length; beg += CLS_BATCH) {
      const batch = crops.slice(beg, beg + CLS_BATCH);
      const tensor = new Float32Array(batch.length * 3 * 48 * 192);
      batch.forEach((img, i) => {
        tensor.set(preprocessCls(img), i * 3 * 48 * 192);
      });
      const res = await cls.run({ x: new ort.Tensor('float32', tensor, [batch.length, 3, 48, 192]) });
      const data = res[cls.outputNames[0]].data as Float32Array;
      const dims = res[cls.outputNames[0]].dims;
      const classes = dims[1] || 2;
      batch.forEach((_, i) => {
        const p0 = data[i * classes];
        const p1 = data[i * classes + 1];
        if (p1 > p0 && p1 > 0.9) out[beg + i] = rotate180(batch[i]);
      });
    }
    return out;
  }

  private async runRec(
    crops: OcrImage[],
    boxes: { box: import('./ocr-image').OcrLine['box']; detScore: number }[],
    rec: InferenceSession,
    characters: string[],
    ort: OrtModule,
  ): Promise<OcrLine[]> {
    const wh = crops.map((c) => c.width / c.height);
    const order = crops.map((_, i) => i).sort((a, b) => wh[a] - wh[b]);
    const results: OcrLine[] = new Array(crops.length);
    for (let beg = 0; beg < order.length; beg += REC_BATCH) {
      const idxs = order.slice(beg, beg + REC_BATCH);
      const batchImgs = idxs.map((ci) => crops[ci]);
      const input = preprocessRecBatch(batchImgs);
      const res = await rec.run({ x: new ort.Tensor('float32', input.tensor, [input.batch, 3, 48, input.width]) });
      const outTensor = res[rec.outputNames[0]];
      const dims = outTensor.dims as number[];
      const decoded = ctcDecode(outTensor.data as Float32Array, dims[0], dims[1], dims[2], characters);
      idxs.forEach((ci, bi) => {
        const quad = boxes[ci].box.map((p) => [Math.round(p[0]), Math.round(p[1])] as [number, number]);
        results[ci] = { text: decoded[bi].text, confidence: decoded[bi].confidence, box: quad, detScore: boxes[ci].detScore };
      });
    }
    return results;
  }

  /** 识别单张图片（PNG/JPG 等已编码字节），返回阅读顺序文本与带四点框的行列表。 */
  async recognizeImage(bytes: Uint8Array): Promise<OcrImageResult> {
    const start = Date.now();
    const { det, cls, rec, characters } = await this.sessions();
    const ort = require('onnxruntime-node') as OrtModule;
    const image = await this.decodeImage(bytes);
    const input = preprocessDet(image);
    const detRes = await det.run({ x: new ort.Tensor('float32', input.tensor, [1, 3, input.height, input.width]) });
    const detData = detRes[det.outputNames[0]].data as Float32Array;
    const candidates = dbPostProcess(detData, input.width, input.height, image.width, image.height).slice(0, MAX_DET_BOXES);
    if (!candidates.length) return { text: '', lines: [], width: image.width, height: image.height, elapsedMs: Date.now() - start };
    const crops = candidates.map((c) => cropPerspective(image, c.box));
    const oriented = await this.runCls(crops, cls, ort);
    const all = await this.runRec(oriented, candidates, rec, characters, ort);
    const lines = all.filter((l) => l.text.trim().length > 0 && l.confidence >= MIN_CONFIDENCE);
    return {
      text: lines.map((l) => l.text).join('\n'),
      lines,
      width: image.width,
      height: image.height,
      elapsedMs: Date.now() - start,
    };
  }

  /** 逐页栅格化扫描 PDF（内存友好，一次只渲染一页），无需外部 pdfCommand。 */
  async recognizePdf(bytes: Uint8Array, maxPages = 5, scale = 1.5): Promise<OcrPdfResult> {
    const start = Date.now();
    await this.sessions();
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: bytes });
    try {
      const info = await parser.getInfo();
      const totalPages = Number(info.total) || 0;
      const count = Math.max(0, Math.min(totalPages, Math.max(1, Math.min(20, Math.floor(maxPages) || 5))));
      const pages: OcrPdfPageResult[] = [];
      for (let p = 1; p <= count; p++) {
        const shot = await parser.getScreenshot({ partial: [p], scale, imageDataUrl: false, imageBuffer: true });
        const first = shot.pages[0];
        if (!first?.data) continue;
        const res = await this.recognizeImage(first.data);
        pages.push({ page: p, text: res.text, lines: res.lines });
      }
      const text = pages.map((page) => `--- page ${page.page} ---\n${page.text}`).join('\n\n');
      return { pages, text, rendered: pages.length, totalPages, elapsedMs: Date.now() - start };
    } finally {
      await parser.destroy().catch(() => undefined);
    }
  }
}
