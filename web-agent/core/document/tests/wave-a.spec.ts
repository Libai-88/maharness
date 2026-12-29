import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { documentService } from '../service';
import { validateDocumentFull } from '../batch-validate';
import { editPdfBytes, parsePageRange } from '../pdf-pages';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

async function makeRichDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>一、研究背景</w:t></w:r><w:hyperlink r:id="rLink1"><w:r><w:t>参考链接</w:t></w:r></w:hyperlink><w:hyperlink r:id="rLink2"><w:r><w:t>危险链接</w:t></w:r></w:hyperlink></w:p>
      <w:p><w:pPr><w:pStyle w:val="3"/></w:pPr><w:r><w:t>机理分析段落</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:endnoteReference w:id="5"/></w:r><w:ins w:id="99" w:author="A"><w:r><w:t>新增修订词</w:t></w:r></w:ins></w:p>
      <w:p><w:commentRangeStart w:id="10"/><w:r><w:t>带批注的结论句</w:t></w:r><w:commentRangeEnd w:id="10"/><w:r><w:commentReference w:id="10"/></w:r></w:p>
      <w:p><w:r><w:t>TODO: 待补充实验数据</w:t></w:r></w:p>
    </w:body></w:document>`,
  );
  zip.file(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rLink1" Type="${R_NS}/hyperlink" Target="https://example.com/report" TargetMode="External"/>
      <Relationship Id="rLink2" Type="${R_NS}/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
    </Relationships>`,
  );
  zip.file(
    'word/footnotes.xml',
    `<w:footnotes xmlns:w="${W_NS}"><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:t>分隔线</w:t></w:r></w:p></w:footnote><w:footnote w:id="2"><w:p><w:r><w:t>这是脚注二</w:t></w:r></w:p></w:footnote></w:footnotes>`,
  );
  zip.file(
    'word/endnotes.xml',
    `<w:endnotes xmlns:w="${W_NS}"><w:endnote w:id="5"><w:p><w:r><w:t>这是尾注五</w:t></w:r></w:p></w:endnote></w:endnotes>`,
  );
  zip.file(
    'word/comments.xml',
    `<w:comments xmlns:w="${W_NS}">
      <w:comment w:id="10" w:author="王老师" w:date="2026-12-20T10:00:00Z"><w:p w14:paraId="AAAA0002" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:r><w:t>建议核对样本量</w:t></w:r></w:p></w:comment>
      <w:comment w:id="11" w:author="李同学" w:date="2026-12-21T10:00:00Z"><w:p w14:paraId="BBBB0002" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:r><w:t>已核对，n=120</w:t></w:r></w:p></w:comment>
      <w:comment w:id="12" w:author="王老师" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:p w14:paraId="CCCC0001"><w:r><w:t>孤儿批注：整段已删除</w:t></w:r></w:p></w:comment>
    </w:comments>`,
  );
  zip.file(
    'word/commentsExtended.xml',
    `<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"><w15:commentEx w15:paraId="BBBB0002" w15:paraIdParent="AAAA0002"/></w15:commentsEx>`,
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function makeNotesPptx(): Promise<Buffer> {
  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const zip = new JSZip();
  zip.file(
    'ppt/presentation.xml',
    `<p:presentation xmlns:p="${P}" xmlns:r="${R_NS}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R_NS}/slide" Target="slides/slide1.xml"/></Relationships>`,
  );
  zip.file(
    'ppt/slides/slide1.xml',
    `<p:sld xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>幻灯片正文</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  );
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rN1" Type="${R_NS}/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
  );
  zip.file(
    'ppt/notesSlides/notesSlide1.xml',
    `<p:notes xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>开场先讲研究动机</a:t></a:r></a:p><a:p><a:r><a:t>强调第3页数据</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:notes>`,
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function samplePdf(pageCount = 3): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) doc.addPage([300, 400]);
  return Buffer.from(await doc.save());
}

describe('Wave A：Word 批注/脚注尾注/超链接与 PPT 演讲者备注解析', () => {
  test('DOCX 富标注解析保留原段落锚点索引、挂接回复线程、隔离危险链接与孤儿批注', async () => {
    const bytes = await makeRichDocx();
    const content = await documentService.read(bytes, 'docx');
    const paras = content.blocks.filter((b) => b.id.startsWith('word/document.xml#'));
    assert.deepEqual(
      paras.slice(0, 4).map((b) => b.id),
      ['word/document.xml#0', 'word/document.xml#1', 'word/document.xml#2', 'word/document.xml#3'],
    );
    assert.equal(paras[0].headingLevel, 1);
    assert.equal(paras[1].headingLevel, 3);
    assert.deepEqual(paras[0].links, [{ text: '参考链接', href: 'https://example.com/report' }]);
    assert.ok(paras[1].notes?.some((n) => n.kind === 'footnote' && n.text.includes('脚注二')));
    assert.ok(paras[1].notes?.some((n) => n.kind === 'endnote' && n.text.includes('尾注五')));
    const onBlock = paras[2].comments ?? [];
    const main = onBlock.find((c) => c.id === '10');
    const reply = onBlock.find((c) => c.id === '11');
    assert.equal(main?.author, '王老师');
    assert.equal(reply?.parentId, '10');
    assert.ok(!onBlock.some((c) => c.id === '12'));
    assert.ok(content.annotations?.some((c) => c.id === '12'));
    assert.ok(content.warnings.some((w) => w.includes('修订')));
  });

  test('PPTX 演讲者备注单独成只读块，排除页码占位符且不干扰原 txBody 序号', async () => {
    const content = await documentService.read(await makeNotesPptx(), 'pptx');
    const notes = content.blocks.filter((b) => b.speakerNotes);
    assert.equal(notes.length, 1);
    assert.ok(notes[0].text.includes('开场先讲研究动机'));
    assert.ok(notes[0].text.includes('强调第3页数据'));
    assert.ok(!notes[0].text.split('\n').includes('1'));
    assert.ok(content.blocks.some((b) => b.id === 'slide1.xml:txBody:0' || b.text === '幻灯片正文'));
  });
});

describe('Wave A：真实 worker 深度批量体检', () => {
  test('validateOffice 在 worker 线程识别跳级、必需章节缺失、占位符、批注与修订遗留', async () => {
    const bytes = await makeRichDocx();
    const report = await documentService.validateOffice(bytes, 'docx', { requiredSections: ['实验结论'] });
    const issueCodes = report.issues.map((i) => i.code);
    const warnCodes = report.warnings.map((i) => i.code);
    assert.ok(issueCodes.includes('HEADING_LEVEL_SKIP'), `issues: ${issueCodes.join(',')}`);
    assert.ok(issueCodes.includes('REQUIRED_SECTION_MISSING'));
    assert.ok(issueCodes.some((c) => c.includes('PLACEHOLDER')));
    assert.ok(warnCodes.includes('UNRESOLVED_COMMENTS'), `warnings: ${warnCodes.join(',')}`);
    assert.ok(warnCodes.includes('TRACKED_REVISIONS_LEFT'));
    const clean = await documentService.validateOffice(bytes, 'docx', { checkPlaceholders: false, requiredSections: ['研究背景'] });
    assert.ok(!clean.issues.some((i) => i.code === 'REQUIRED_SECTION_MISSING'));
  });

  test('validateDocumentFull 用 OOXML 真结构替代旧魔数误判，CSV 支持引号逗号与 BOM', async () => {
    const corruptZip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(128, 7)]);
    const badDocx = await validateDocumentFull('broken.docx', corruptZip);
    assert.equal(badDocx.ok, false);
    const goodCsv = await validateDocumentFull('a.csv', Buffer.from('﻿name,note\r\n"甲,乙",合格\r\n丙,正常\r\n'));
    assert.equal(goodCsv.ok, true, JSON.stringify(goodCsv.issues));
    const badCsv = await validateDocumentFull('bad.csv', Buffer.from('a,b\n1,2\n3,4,5\n'));
    assert.ok(badCsv.issues.some((i) => i.code === 'COLUMN_MISMATCH'));
    const xlsx = await import('exceljs');
    const wb = new xlsx.default.Workbook();
    wb.addWorksheet('数据').getCell('A1').value = { formula: 'A2*2', result: '#REF!' } as never;
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const xres = await validateDocumentFull('book.xlsx', buf);
    assert.ok(xres.warnings.some((w) => w.code === 'FORMULA_ERROR_CACHE'));
  });
});

describe('Wave A：PDF 页面工具箱核心与 worker 执行', () => {
  test('页码范围解析严格边界校验', () => {
    assert.deepEqual(parsePageRange('1,3-4,4', 5), [1, 3, 4, 4]);
    assert.throws(() => parsePageRange('0', 5));
    assert.throws(() => parsePageRange('4-2', 5));
    assert.throws(() => parsePageRange('6', 5));
    assert.throws(() => parsePageRange('abc', 5));
  });

  test('editPdf worker 支持合并、重排重复页、抽取、删除、旋转、页码与水印', async () => {
    const p3 = await samplePdf(3);
    const p2 = await samplePdf(2);
    const merged = await documentService.editPdf([{ bytes: p3 }, { bytes: p2, pages: '2' }], {
      operation: 'merge',
      pageNumbers: true,
      watermarkText: 'DRAFT',
    });
    assert.equal(merged.pageCount, 4);
    assert.equal((await PDFDocument.load(merged.bytes)).getPageCount(), 4);

    const reordered = await documentService.editPdf([{ bytes: p3 }], {
      operation: 'reorder',
      order: [3, 1, 1],
      rotations: [{ page: 1, degrees: 90 }],
    });
    const rDoc = await PDFDocument.load(reordered.bytes);
    assert.equal(rDoc.getPageCount(), 3);
    assert.equal(rDoc.getPage(0).getRotation().angle, 90);
    assert.equal(rDoc.getPage(1).getRotation().angle, 0);

    const extracted = await editPdfBytes([{ bytes: p3 }], { operation: 'extract', pages: '2-3' });
    assert.equal(extracted.pageCount, 2);
    const deleted = await editPdfBytes([{ bytes: p3 }], { operation: 'delete', pages: '1,3' });
    assert.equal(deleted.pageCount, 1);
    await assert.rejects(() => editPdfBytes([{ bytes: p3 }], { operation: 'delete', pages: '1-3' }), /不能删除全部页面/);
    await assert.rejects(() => editPdfBytes([{ bytes: p3 }], { operation: 'extract', pages: '99' }), /超出有效范围/);
    await assert.rejects(() => editPdfBytes([{ bytes: p3 }], { operation: 'watermark', watermarkText: '中文' }), /WinAnsi/);
    await assert.rejects(() => editPdfBytes([{ bytes: Buffer.from('not pdf') }], { operation: 'extract' }), /加密、损坏/);
  });
});
