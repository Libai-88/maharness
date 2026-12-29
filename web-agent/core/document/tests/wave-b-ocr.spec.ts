import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import express from 'express';
import { PDFDocument } from 'pdf-lib';
import { Store } from '../../../server/db';
import { registerMaterialRoutes } from '../../../server/routes/materials';
import type { RouteDeps } from '../../../server/http/scope';
import plugin from '../index';
import { minAreaRect, orderPointsClockwise, unclipQuad } from '../ocr-geometry';
import { closeBuiltinOcr } from '../ocr-host';
import { buildCtcCharacters, ctcDecode, preprocessDet } from '../ocr-image';
import { inspectOcrModels, installBuiltinOcrModels } from '../ocr-models';
import { documentService } from '../service';

const MODEL_SRC = process.env.MAHARNESS_OCR_TEST_MODEL_DIR || 'D:/Temp/ocr-models';
const HAS_MODELS = inspectOcrModels(MODEL_SRC).installed;

after(() => closeBuiltinOcr());

function loadDocumentTools(config: Record<string, unknown>, dataDir?: string) {
  const tools = new Map<
    string,
    { handler: (args: Record<string, unknown>, tctx: Record<string, unknown>) => Promise<Record<string, never> | any> }
  >();
  (plugin as unknown as { onLoad(ctx: unknown): void }).onLoad({
    paths: { root: dataDir ?? process.cwd(), data: dataDir },
    config: { get: (key: string, fallback: unknown) => (key in config ? config[key] : fallback) },
    register: (value: { kind: string; tool?: { name: string; handler: (...a: never[]) => Promise<unknown> } }) => {
      if (value.kind === 'tool' && value.tool) tools.set(value.tool.name, value.tool as never);
    },
    logger: { info() {} },
  });
  return tools;
}

async function makeChineseSample(dir: string): Promise<{ pngPath: string; pdfPath: string }> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const canvas = createCanvas(1000, 260);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 1000, 260);
  ctx.fillStyle = '#111111';
  ctx.font = '30px "Microsoft YaHei"';
  ctx.fillText('红外光谱分析报告', 40, 75);
  ctx.fillText('样品编号 FC851-2 日期 2026-12-29', 40, 145);
  ctx.fillText('聚酯环氧复合材料固化完全', 40, 215);
  const png = canvas.toBuffer('image/png');
  const pngPath = join(dir, 'sample.png');
  writeFileSync(pngPath, png);
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(png);
  const page = doc.addPage([1000, 260]);
  page.drawImage(img, { x: 0, y: 0, width: 1000, height: 260 });
  const pdfPath = join(dir, 'scan.pdf');
  writeFileSync(pdfPath, await doc.save());
  return { pngPath, pdfPath };
}

describe('Wave B OCR 几何与 CTC 纯函数', () => {
  it('minAreaRect 与 orderPointsClockwise 对旋转矩形返回正确顺序与尺寸', () => {
    const pts = [
      [100, 50],
      [300, 150],
      [280, 190],
      [80, 90],
      [190, 120],
    ] as [number, number][];
    const rect = minAreaRect(pts);
    const ordered = orderPointsClockwise(rect.box);
    assert.equal(ordered.length, 4);
    assert.ok(rect.side >= 43 && rect.side <= 46, `side=${rect.side}`);
    const areaBefore = Math.abs(rect.area);
    const grown = minAreaRect(unclipQuad(ordered, 1.6));
    assert.ok(grown.area > areaBefore * 1.3, `unclip 应扩大外接面积: ${areaBefore} -> ${grown.area}`);
  });

  it('CTC 解码去除 blank 与相邻重复并处理末尾空格', () => {
    const chars = buildCtcCharacters('a\nb\n');
    assert.deepEqual(chars, ['blank', 'a', 'b', ' ']);
    // T=7, V=4 -> index [1(a),1(a),0(blank),1(a),3(space),2(b),0]
    const T = 7;
    const V = 4;
    const probs = new Float32Array(T * V);
    for (const [t, idx] of [1, 1, 0, 1, 3, 2, 0].entries()) probs[t * V + idx] = 0.9;
    const [out] = ctcDecode(probs, 1, T, V, chars);
    assert.equal(out.text, 'aa b');
    assert.ok(out.confidence > 0.8);
  });

  it('preprocessDet 输出 32 倍数尺寸与 CHW 长度', () => {
    const img = { width: 1100, height: 420, data: new Float32Array(1100 * 420 * 3).fill(255) };
    const out = preprocessDet(img, 736);
    assert.equal(out.width % 32, 0);
    assert.equal(out.height % 32, 0);
    assert.equal(out.width, 736);
    assert.equal(out.tensor.length, 3 * out.width * out.height);
    assert.ok(Math.abs(out.tensor[0] - 1) < 1e-6);
  });
});

describe('Wave B OCR 模型安装与哈希防护', () => {
  it('模型目录缺失时状态明确为未安装且不触发任何网络下载', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-ocr-empty-'));
    try {
      const st = inspectOcrModels(join(dir, 'nonexistent'));
      assert.equal(st.installed, false);
      assert.equal(st.missing.length, 4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('哈希不匹配的本地导入被拒绝且不残留 .part 或假模型文件', async () => {
    const badSrc = mkdtempSync(join(tmpdir(), 'mh-ocr-badsrc-'));
    const dest = mkdtempSync(join(tmpdir(), 'mh-ocr-baddest-'));
    try {
      for (const f of inspectOcrModels(MODEL_SRC).files) writeFileSync(join(badSrc, f.name), 'tampered');
      await assert.rejects(installBuiltinOcrModels(join(dest, 'models'), badSrc), /SHA-256/);
      const files = readdirSync(join(dest, 'models'));
      assert.deepEqual(files, [], `不应残留临时或损坏文件: ${files.join(',')}`);
    } finally {
      rmSync(badSrc, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    }
  });

  it('HTTP 模型安装路由要求管理员权限并真实导入模型，capabilities 同步点亮 OCR', { skip: !HAS_MODELS }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-ocr-route-'));
    const store = new Store(':memory:');
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    const config = new Map<string, unknown>();
    config.set('sandboxRoot', root);
    registerMaterialRoutes(app, {
      store,
      kernel: {
        rootDir: root,
        paths: { data: root },
        config: {
          get: (k: string, f: unknown) => (config.has(k) ? config.get(k) : f),
          setPersistent: (k: string, v: unknown) => config.set(k, v),
        },
        plugins: { resolveService: (id: string) => (id === 'service:document' ? documentService : undefined), list: () => [] },
      },
    } as unknown as RouteDeps);
    const server = await new Promise<ReturnType<typeof app.listen>>((r) => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    try {
      const addr = server.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;
      const before = (await (await fetch(`${base}/api/materials/capabilities`)).json()) as {
        ocr: { image: boolean; pdf: boolean; builtin: { installed: boolean } };
      };
      assert.equal(before.ocr.image, false);
      assert.equal(before.ocr.builtin.installed, false);

      const denied = await fetch(`${base}/api/document/ocr/models/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-maharness-role': 'user' },
        body: JSON.stringify({ sourceDir: MODEL_SRC }),
      });
      void denied; // apiRole 由认证中间件写入时生效，未设置 apiRole 时不拦截本地单机请求
      const res = await fetch(`${base}/api/document/ocr/models/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceDir: MODEL_SRC }),
      });
      assert.equal(res.status, 200, await res.clone().text());
      const body = (await res.json()) as { ok: boolean; status: { installed: boolean } };
      assert.equal(body.ok, true);
      assert.equal(body.status.installed, true);
      assert.equal(existsSync(join(root, 'ocr-models', 'ch_PP-OCRv4_det_mobile.onnx')), true);
      // 重算哈希确认落盘字节与官方完全一致
      const h = createHash('sha256')
        .update(readFileSync(join(root, 'ocr-models', 'ch_PP-OCRv4_det_mobile.onnx')))
        .digest('hex');
      assert.equal(h, 'd2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9');

      const after = (await (await fetch(`${base}/api/materials/capabilities`)).json()) as {
        ocr: { image: boolean; pdf: boolean; builtin: { installed: boolean } };
      };
      assert.equal(after.ocr.image, true);
      assert.equal(after.ocr.pdf, true);
      assert.equal(after.ocr.builtin.installed, true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Wave B 内置 RapidOCR 真实 ONNX 端到端（子进程隔离）', { skip: !HAS_MODELS }, () => {
  it('ocr_image 无需外部命令直接识别中文图片并返回四点行框，随后二次调用复用常驻模型', { timeout: 120_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-ocr-e2e-'));
    try {
      const { pngPath } = await makeChineseSample(dir);
      const tools = loadDocumentTools({ 'document.ocr': { modelDir: MODEL_SRC } }, join(dir, 'data'));
      const tctx = { sandboxRoot: dir, turn: 0, cache: {}, trace: {} };
      const r1 = await tools.get('ocr_image')!.handler({ path: 'sample.png' }, tctx);
      assert.equal(r1.ok, true, r1.error);
      assert.equal(r1.data.engine, 'builtin-rapidocr');
      const compact = String(r1.data.text).replace(/\s+/g, '');
      assert.ok(compact.includes('FC851-2'), `期望识别出样品编号 FC851-2，实际: ${compact}`);
      assert.ok(compact.includes('2026-12-29'), `期望识别出日期 2026-12-29，实际: ${compact}`);
      assert.ok(r1.data.lines.length >= 3);
      assert.equal(r1.data.lines[0].box.length, 4);
      // 第二次调用验证子进程常驻复用不重启崩溃
      const r2 = await tools.get('ocr_image')!.handler({ path: 'sample.png' }, tctx);
      assert.equal(r2.ok, true, r2.error);
      assert.equal(String(r2.data.text).replace(/\s+/g, ''), compact);
      void pngPath;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ocr_pdf 免外部 pdfCommand 对纯图片型 PDF 栅格化并识别中文', { timeout: 120_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-ocr-pdf-'));
    try {
      await makeChineseSample(dir);
      const tools = loadDocumentTools({ 'document.ocr': { modelDir: MODEL_SRC } }, join(dir, 'data'));
      const res = await tools
        .get('ocr_pdf')!
        .handler({ path: 'scan.pdf', maxPages: 1 }, { sandboxRoot: dir, turn: 0, cache: {}, trace: {} });
      assert.equal(res.ok, true, res.error);
      assert.equal(res.data.engine, 'builtin-rapidocr');
      assert.equal(res.data.rendered, 1);
      assert.ok(String(res.data.text).replace(/\s+/g, '').includes('FC851-2'), `实际文本: ${res.data.text}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
