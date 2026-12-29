import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { PDFParse } from 'pdf-parse';
import { renderPdfTemplate } from '../pdf-template';
import documentPlugin from '../index';

type Tool = { handler: (args: Record<string, unknown>, ctx: unknown) => Promise<Record<string, unknown>> };

const HAS_CN_FONT = existsSync('C:\\Windows\\Fonts\\simhei.ttf') || existsSync('C:\\Windows\\Fonts\\NotoSansSC-VF.ttf');

function loadTools(root: string): Map<string, Tool> {
  const tools = new Map<string, Tool>();
  (documentPlugin as unknown as { onLoad: (ctx: unknown) => void }).onLoad({
    register(v: { kind: string; tool?: Tool & { name: string } }) {
      if (v.kind === 'tool' && v.tool) tools.set(v.tool.name, v.tool);
    },
    logger: { info() {} },
    kernel: { rootDir: root },
    config: { get: (_k: string, fallback: unknown) => fallback },
  });
  return tools;
}

describe('pdfme 无头批量模板 PDF 生成', () => {
  it('引擎 report 模式生成多页中文报告并自动分页重复表头，文本可无损提取', { skip: !HAS_CN_FONT }, async () => {
    const fontPath = existsSync('C:\\Windows\\Fonts\\simhei.ttf')
      ? 'C:\\Windows\\Fonts\\simhei.ttf'
      : 'C:\\Windows\\Fonts\\NotoSansSC-VF.ttf';
    const fontData = new Uint8Array(readFileSync(fontPath));
    const rows = Array.from({ length: 50 }, (_, i) => [`FC85${i}`, `聚酯样品第${i + 1}批`, `${(1000 + i * 3.5).toFixed(1)}`]);
    const res = await renderPdfTemplate(
      {
        mode: 'report',
        title: '红外定量批次报告',
        subtitle: '日期 2026-12-29 · pdfme 无头批量生成',
        columns: ['样品编号', '名称', '峰面积'],
        rows,
        pageRows: 15,
      },
      fontData,
    );
    assert.equal(res.report.pages, 4, '50 行按每页 15 行应分为 4 页');
    assert.equal(res.report.inputCount, 50);
    assert.ok(res.bytes.length < 1024 * 1024, `子集嵌入 PDF 应轻量，实际 ${res.bytes.length} 字节`);
    const parser = new PDFParse({ data: new Uint8Array(res.bytes) });
    const text = await parser.getText();
    await parser.destroy();
    assert.equal(text.pages.length, 4);
    for (const page of text.pages) assert.match(page.text, /样品编号/, '每一页都必须重复表头');
    assert.match(text.pages[3].text, /聚酯样品第50批/);
  });

  it('pages 自定义模板模式与中文缺字拒绝、沙箱外字体路径拒绝', { skip: !HAS_CN_FONT }, async () => {
    const fontPath = existsSync('C:\\Windows\\Fonts\\simhei.ttf')
      ? 'C:\\Windows\\Fonts\\simhei.ttf'
      : 'C:\\Windows\\Fonts\\NotoSansSC-VF.ttf';
    const fontData = new Uint8Array(readFileSync(fontPath));
    const custom = await renderPdfTemplate(
      {
        mode: 'pages',
        template: {
          basePdf: { width: 148, height: 105 },
          schemas: [
            [
              { name: 'certNo', type: 'text', position: { x: 10, y: 10 }, width: 128, height: 10, fontSize: 11 },
              { name: 'holder', type: 'text', position: { x: 10, y: 28 }, width: 128, height: 14, fontSize: 20 },
              { name: 'notes', type: 'text', position: { x: 10, y: 50 }, width: 128, height: 20, fontSize: 9 },
            ],
          ],
        },
        data: [
          { certNo: 'CERT-001', holder: '张三', notes: '实验室资质认证证书 · 第 1 份' },
          { certNo: 'CERT-002', holder: '李四', notes: '实验室资质认证证书 · 第 2 份' },
          { certNo: 'CERT-003', holder: '王五', notes: '实验室资质认证证书 · 第 3 份' },
        ],
      },
      fontData,
    );
    assert.equal(custom.report.pages, 3);
    const parser = new PDFParse({ data: new Uint8Array(custom.bytes) });
    const text = await parser.getText();
    await parser.destroy();
    assert.match(text.pages[1].text, /CERT-002/);
    assert.match(text.pages[1].text, /李四/);

    // 纯拉丁字体渲染中文必须被 fontkit 字形检查明确拦截
    const arialPath = 'C:\\Windows\\Fonts\\arial.ttf';
    if (existsSync(arialPath)) {
      const arial = new Uint8Array(readFileSync(arialPath));
      await assert.rejects(renderPdfTemplate({ mode: 'report', columns: ['编号'], rows: [['中文']] }, arial), /缺少以下中文字形/);
    }

    // 工具层沙箱与字体目录边界
    const root = mkdtempSync(join(tmpdir(), 'mh-pdf-tpl-'));
    try {
      const tools = loadTools(root);
      const tool = tools.get('pdf_template');
      assert.ok(tool, 'pdf_template 工具必须已注册');
      const outside = await tool.handler(
        { mode: 'report', columns: ['编号'], rows: [['1']], fontPath: 'D:\\Temp\\foo.ttf' },
        {
          sessionId: 'pdf-tpl',
          runId: 'r1',
          turn: 1,
          sandboxRoot: root,
        },
      );
      assert.equal(outside.ok, false);
      assert.match(String(outside.error), /fontPath/);

      const ttc = await tool.handler(
        { mode: 'report', columns: ['编号'], rows: [['1']], fontPath: 'C:\\Windows\\Fonts\\msyh.ttc' },
        {
          sessionId: 'pdf-tpl',
          runId: 'r1',
          turn: 1,
          sandboxRoot: root,
        },
      );
      assert.equal(ttc.ok, false);
      assert.match(String(ttc.error), /\.ttc|\.ttf/);

      const ok = await tool.handler(
        { mode: 'report', title: '测试报告', columns: ['编号'], rows: [['A-1'], ['A-2']] },
        {
          sessionId: 'pdf-tpl',
          runId: 'r-ok',
          turn: 1,
          sandboxRoot: root,
        },
      );
      assert.equal(ok.ok, true, String(ok.error));
      const data = ok.data as { path: string };
      const outFile = join(root, data.path);
      assert.ok(existsSync(outFile));
      assert.equal((await PDFDocument.load(readFileSync(outFile))).getPageCount(), 1);
      mkdirSync(join(root, 'work'), { recursive: true });
      writeFileSync(join(root, 'work', '占位.txt'), 'ok');
      assert.ok(existsSync(outFile), '工具另存不覆盖工作区其他文件');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('report 标题、副标题与表格边距在真实 PDF 坐标中互不重叠', { skip: !HAS_CN_FONT }, async () => {
    const fontPath = existsSync('C:\\Windows\\Fonts\\simhei.ttf')
      ? 'C:\\Windows\\Fonts\\simhei.ttf'
      : 'C:\\Windows\\Fonts\\NotoSansSC-VF.ttf';
    const res = await renderPdfTemplate(
      {
        mode: 'report',
        title: '3N 聚酯环氧样品批次汇总报告',
        subtitle: 'pdfme 批量模板引擎（Wave D）· 中文黑体子集嵌入 · 每页自动重复表头',
        columns: ['样品编号', '生产批次', '拉伸强度 MPa', '断裂伸长率 %'],
        rows: Array.from({ length: 20 }, (_, i) => [`FC851-${i + 1}`, `B00${i + 1}`, '68.20', '4.80']),
        pageRows: 14,
      },
      new Uint8Array(readFileSync(fontPath)),
    );
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(res.bytes), useSystemFonts: true }).promise;
    try {
      const page = await doc.getPage(1);
      const tc = await page.getTextContent();
      const findItem = (key: string) =>
        tc.items.find((it) => 'str' in it && String((it as { str: string }).str).includes(key)) as
          | { transform: number[]; width: number }
          | undefined;
      const titleItem = findItem('3N 聚酯环氧样品批次汇总报告');
      const subtitleItem = findItem('pdfme 批量模板引擎');
      const headerItem = findItem('样品编号');
      assert.ok(titleItem && subtitleItem && headerItem, '首页必须提取到标题、副标题与表头文字');
      const titleBaselineFromTop = 841.89 - titleItem.transform[5];
      const subtitleBaselineFromTop = 841.89 - subtitleItem.transform[5];
      assert.ok(
        subtitleBaselineFromTop - titleBaselineFromTop >= 18,
        `副标题基线应在标题下方至少 18pt（实测标题 ${titleBaselineFromTop.toFixed(1)}、副标题 ${subtitleBaselineFromTop.toFixed(1)}），不得重叠`,
      );
      const headerXpt = headerItem.transform[4];
      assert.ok(headerXpt > 44 && headerXpt < 75, `表格首列文字应位于左侧 16mm 页边距内（实测 x=${headerXpt.toFixed(1)}pt）`);
      const headerLast = findItem('断裂伸长率 %');
      assert.ok(headerLast && headerLast.transform[4] + headerLast.width < 841.89 * (210 / 297) - 20, '最后一列不得越出页面右边距');
    } finally {
      await doc.destroy();
    }
  });
});
