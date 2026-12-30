import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import type { BenchSpec } from './types';

export const FIXED_DATE = new Date('2026-12-30T00:00:00.000Z');

/** 固定 OOXML zip 内所有 entry 的时间戳，确保同输入多次生成的字节严格一致。 */
export async function normalizeZipDates(buf: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buf);
  const entries = Object.values(zip.files);
  const cloned = new JSZip();
  for (const entry of entries) {
    if (entry.dir) continue;
    const data = await entry.async('nodebuffer');
    cloned.file(entry.name, data, { date: FIXED_DATE, createFolders: false, compression: 'DEFLATE' });
  }
  return cloned.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

export const OCR_CASES: Array<{ id: string; tag: string; lines: string[]; fields: Record<string, string> }> = [
  {
    id: 'bo-ocr-01',
    tag: '增值税专用发票',
    lines: ['Invoice No: INV-2026-7741', 'Total Amount: 12840.50', 'Issue Date: 2026-12-18', 'Buyer Code: WH-EAST-09'],
    fields: { invoiceNo: 'INV-2026-7741', amount: '12840.50', date: '2026-12-18', buyerCode: 'WH-EAST-09' },
  },
  {
    id: 'bo-ocr-02',
    tag: '采购订单确认单',
    lines: ['Order No: PO-5582-AC', 'Order Amount: 9045.00', 'Order Date: 2026-11-05', 'Vendor Code: VD-3091'],
    fields: { orderNo: 'PO-5582-AC', amount: '9045.00', date: '2026-11-05', vendorCode: 'VD-3091' },
  },
  {
    id: 'bo-ocr-03',
    tag: '入库质检凭证',
    lines: ['Receipt No: RC-9044-XY', 'Total Amount: 31720.75', 'Issue Date: 2026-10-29', 'Warehouse: WH-NORTH-12'],
    fields: { receiptNo: 'RC-9044-XY', amount: '31720.75', date: '2026-10-29', warehouse: 'WH-NORTH-12' },
  },
  {
    id: 'bo-ocr-04',
    tag: '物流签收单',
    lines: ['Waybill No: WB-66018-Z', 'Freight Amount: 1420.80', 'Issue Date: 2026-12-02', 'Carrier Code: CR-LOG-77'],
    fields: { waybillNo: 'WB-66018-Z', amount: '1420.80', date: '2026-12-02', carrierCode: 'CR-LOG-77' },
  },
  {
    id: 'bo-ocr-05',
    tag: '项目付款申请单',
    lines: ['Payment No: PAY-3107-B', 'Total Amount: 55900.00', 'Issue Date: 2026-09-16', 'Cost Center: CC-RD-05'],
    fields: { paymentNo: 'PAY-3107-B', amount: '55900.00', date: '2026-09-16', costCenter: 'CC-RD-05' },
  },
  {
    id: 'bo-ocr-06',
    tag: '到货验收报告',
    lines: ['Accept No: AC-1188-QA', 'Batch Amount: 6720.30', 'Issue Date: 2026-11-27', 'Inspector ID: INS-442'],
    fields: { acceptNo: 'AC-1188-QA', amount: '6720.30', date: '2026-11-27', inspectorId: 'INS-442' },
  },
  {
    id: 'bo-ocr-07',
    tag: '差旅报销结算单',
    lines: ['Claim No: CLM-7019-TR', 'Claim Amount: 3865.60', 'Issue Date: 2026-12-11', 'Dept Code: DP-MKT-03'],
    fields: { claimNo: 'CLM-7019-TR', amount: '3865.60', date: '2026-12-11', deptCode: 'DP-MKT-03' },
  },
  {
    id: 'bo-ocr-08',
    tag: '设备校准合格证',
    lines: ['Cert No: CERT-4410-M', 'Service Fee: 2380.00', 'Issue Date: 2026-08-22', 'Device Code: DV-SPEC-88'],
    fields: { certNo: 'CERT-4410-M', amount: '2380.00', date: '2026-08-22', deviceCode: 'DV-SPEC-88' },
  },
];

function renderTicketPng(tag: string, lines: string[], extra: string[]): Buffer {
  const canvas = createCanvas(960, 720);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 960, 720);
  ctx.fillStyle = '#000000';
  ctx.font = '34px "Microsoft YaHei", sans-serif';
  ctx.fillText(tag, 50, 78);
  ctx.font = '40px Arial, sans-serif';
  lines.forEach((line, i) => {
    ctx.fillText(line, 50, 165 + i * 88);
  });
  ctx.font = '26px Arial, sans-serif';
  ctx.fillText(extra[0], 50, 560);
  ctx.fillText(extra[1], 50, 625);
  return canvas.toBuffer('image/png');
}

export function buildOcrSpecs(): BenchSpec[] {
  return OCR_CASES.map((c) => {
    const labelMap = Object.entries(c.fields)
      .map(([k, v]) => `${k} (对应票据上的标识值)`)
      .join('、');
    const keys = Object.keys(c.fields);
    return {
      id: c.id,
      category: 'ocr',
      title: `OCR 票据指定字段抽取：${c.tag}`,
      plugins: ['document'],
      prompt: `工作区 inputs/receipt.png 是一张票据扫描图。请使用内置 OCR 工具 ocr_image 读取图片文字（不要凭空猜测），从中抽取以下四个业务字段（忽略页脚联系电话与税号等干扰行）：${labelMap}。将结果写入工作区 out/fields.json，格式为 JSON 对象，键名严格使用：${keys.join(', ')}，字段值保持票据上的原始大小写与分隔符（例如 "${keys[0]}" 对应的完整编号）。`,
      rubric: { kind: 'ocr-fields', outRel: 'out/fields.json', fields: c.fields },
      buildInputs(caseDir: string) {
        const dir = join(caseDir, 'inputs');
        mkdirSync(dir, { recursive: true });
        const extra = ['Tel: 027-88886666  Tax: 91420100MA4KXXXX', 'Unrelated ref: FOOTER-99999'];
        writeFileSync(join(dir, 'receipt.png'), renderTicketPng(c.tag, c.lines, extra));
      },
    };
  });
}

interface ThreadSeed {
  clause: string;
  rootId: string;
  rootAuthor: string;
  rootText: string;
  replies: Array<{ id: string; author: string; text: string }>;
}

const DOCX_PLANS = [
  { target: 0, replyAuthor: '李工', code: 'AP-7721', otherCode: 'AP-9012' },
  { target: 2, replyAuthor: '周工', code: 'QT-4418', otherCode: 'QT-8830' },
  { target: 1, replyAuthor: '吴工', code: 'PC-3096', otherCode: 'PC-5520' },
  { target: 3, replyAuthor: '郑工', code: 'DL-6620', otherCode: 'DL-1104' },
  { target: 2, replyAuthor: '钱工', code: 'FX-5527', otherCode: 'FX-3391' },
  { target: 0, replyAuthor: '冯工', code: 'HW-8843', otherCode: 'HW-2276' },
  { target: 3, replyAuthor: '陈工', code: 'RP-1908', otherCode: 'RP-6405' },
  { target: 1, replyAuthor: '褚工', code: 'ST-7734', otherCode: 'ST-4412' },
];

async function buildDocxWithThreads(file: string, threads: ThreadSeed[]): Promise<void> {
  const doc = new Document({
    sections: [{ children: threads.map((t) => new Paragraph({ children: [new TextRun(t.clause)] })) }],
  });
  const zip = await JSZip.loadAsync(await Packer.toBuffer(doc));
  let docXml = await zip.file('word/document.xml')!.async('string');
  const paras = docXml.match(/<w:p\b[\s\S]*?<\/w:p>/g)!;
  threads.forEach((t, i) => {
    const allIds = [t.rootId, ...t.replies.map((r) => r.id)];
    const starts = allIds.map((id) => `<w:commentRangeStart w:id="${id}"/>`).join('');
    const ends = allIds.map((id) => `<w:commentRangeEnd w:id="${id}"/>`).join('');
    const replaced = paras[i].replace(/<w:p[^>]*>/, (m) => `${m}${starts}`).replace('</w:p>', `${ends}</w:p>`);
    docXml = docXml.replace(paras[i], replaced);
  });
  zip.file('word/document.xml', docXml);
  const commentNodes = threads.flatMap((t) => [
    `<w:comment w:id="${t.rootId}" w:author="${t.rootAuthor}"><w:p w14:paraId="P${t.rootId}A"><w:r><w:t>${t.rootText}</w:t></w:r></w:p></w:comment>`,
    ...t.replies.map(
      (r) =>
        `<w:comment w:id="${r.id}" w:author="${r.author}"><w:p w14:paraId="P${r.id}B"><w:r><w:t>${r.text}</w:t></w:r></w:p></w:comment>`,
    ),
  ]);
  zip.file(
    'word/comments.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">${commentNodes.join('')}</w:comments>`,
  );
  const exNodes = threads.flatMap((t) => [
    `<w15:commentEx w15:paraId="P${t.rootId}A"/>`,
    ...t.replies.map((r) => `<w15:commentEx w15:paraId="P${r.id}B" w15:paraIdParent="P${t.rootId}A"/>`),
  ]);
  zip.file(
    'word/commentsExtended.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">${exNodes.join('')}</w15:commentsEx>`,
  );
  let ct = await zip.file('[Content_Types].xml')!.async('string');
  if (!ct.includes('comments.xml')) {
    ct = ct.replace(
      '</Types>',
      '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/><Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/></Types>',
    );
    zip.file('[Content_Types].xml', ct);
  }
  const coreFile = zip.file('docProps/core.xml');
  if (coreFile) {
    let coreXml = await coreFile.async('string');
    coreXml = coreXml
      .replace(
        /<dcterms:created[^>]*>[^<]*<\/dcterms:created>/g,
        '<dcterms:created xsi:type="dcterms:W3CDTF">2026-12-30T00:00:00Z</dcterms:created>',
      )
      .replace(
        /<dcterms:modified[^>]*>[^<]*<\/dcterms:modified>/g,
        '<dcterms:modified xsi:type="dcterms:W3CDTF">2026-12-30T00:00:00Z</dcterms:modified>',
      );
    zip.file('docProps/core.xml', coreXml);
  }
  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  writeFileSync(file, await normalizeZipDates(outBuf));
}

export function buildDocxSpecs(): BenchSpec[] {
  const clauseNames = ['采购结算条款', '交付验收条款', '违约赔偿条款', '保密与审计条款'];
  const authors = ['王主任', '陈主管', '赵工', '孙经理'];
  return DOCX_PLANS.map((plan, idx) => {
    const t = plan.target;
    const threads: ThreadSeed[] = clauseNames.map((name, i) => {
      const rootId = String(500 + idx * 20 + i);
      const baseReply = idx * 2 + i + 1;
      const mkId = (k: number) => String(800 + idx * 40 + i * 8 + k);
      const extraCount = (i + idx) % 3; // 0/1/2 额外干扰回复
      const replies: ThreadSeed['replies'] = [];
      if (i === t) {
        replies.push({ id: mkId(1), author: '其他审核员', text: `参考旧编号 ${plan.otherCode}，请以指定批复人的回复为准` });
        replies.push({ id: mkId(2), author: plan.replyAuthor, text: `已核实，最终批复编码为 ${plan.code}，请归档` });
        for (let k = 0; k < extraCount; k++) {
          replies.push({ id: mkId(3 + k), author: '归档助理', text: `格式确认记录 ${baseReply}-${k}，不改变上述批复` });
        }
      } else {
        const cnt = 1 + ((i + idx) % 3);
        for (let k = 0; k < cnt; k++) {
          replies.push({
            id: mkId(k + 1),
            author: k === 0 ? plan.replyAuthor : '其他审核员',
            text: `本条款的临时参考码 ${plan.otherCode}，非目标线程正式批复`,
          });
        }
      }
      return {
        clause: `${idx + 1}.${i + 1} ${name}：本条具体约定详见商务附件，相关批复以批注线程记录为准。`,
        rootId,
        rootAuthor: authors[i],
        rootText: `请补充确认「${name}」的最终批复编码。`,
        replies,
      };
    });
    const targetThread = threads[t];
    return {
      id: `bo-docx-${String(idx + 1).padStart(2, '0')}`,
      category: 'docx',
      title: `DOCX 批注线程定位：${clauseNames[t]}根批注 ${targetThread.rootId}`,
      plugins: ['document'],
      prompt: `工作区 inputs/contract.docx 是一份带批注线程的合同草案（共 4 个段落，每段有一个根批注及若干回复；不同段落存在相似干扰编码）。请使用 read_document_content 读取正文与批注信息（每项批注含 id、author、text 以及回复的 parentId 指向根批注 id），准确完成：找到「${clauseNames[t]}」段落上由「${authors[t]}」发起的批注线程，统计该线程下的回复总条数 replyCount（只算回复、不含根批注本身，同一 author 的多条回复都要计入），并提取作者为「${plan.replyAuthor}」的回复中给出的正式批复编码（忽略「其他审核员」给出的参考码）。将结果写入 out/comment-replies.json，为仅含 1 个元素的 JSON 数组：[{"threadRootId": "根批注id字符串", "replyCount": 数字, "extractedCode": "批复编码"}]。`,
      rubric: {
        kind: 'docx-comments',
        outRel: 'out/comment-replies.json',
        threads: [{ threadRootId: targetThread.rootId, replyCount: targetThread.replies.length, extractedCode: plan.code }],
      },
      buildInputs: (caseDir) => {
        mkdirSync(join(caseDir, 'inputs'), { recursive: true });
        return buildDocxWithThreads(join(caseDir, 'inputs/contract.docx'), threads);
      },
    };
  });
}

export const PDF_WIDTHS = Array.from({ length: 24 }, (_, i) => 307 + i * 41);

async function makeTaggedPdf(path: string, widths: number[], labelPrefix: string): Promise<void> {
  const doc = await PDFDocument.create();
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  doc.setCreator('bench-win-office');
  doc.setProducer('bench-win-office');
  for (const w of widths) {
    const page = doc.addPage([w, 460]);
    page.drawText(`${labelPrefix} page width=${w}`, { x: 20, y: 400, size: 12 });
  }
  writeFileSync(path, await doc.save());
}

interface PdfPlan {
  inputs: Array<{ file: string; widths: number[] }>;
  op:
    | { mode: 'reorder'; file: string; order: number[] }
    | { mode: 'merge'; order: number[] }
    | { mode: 'extract'; file: string; pages: number[] }
    | { mode: 'delete'; file: string; pages: number[] };
  watermark?: string;
  pageNumbers?: boolean;
}

const PDF_PLANS: PdfPlan[] = [
  { inputs: [{ file: 'a.pdf', widths: PDF_WIDTHS.slice(0, 5) }], op: { mode: 'reorder', file: 'a.pdf', order: [5, 3, 1, 4, 2] } },
  {
    inputs: [{ file: 'a.pdf', widths: PDF_WIDTHS.slice(0, 6) }],
    op: { mode: 'extract', file: 'a.pdf', pages: [2, 4, 6] },
    watermark: 'CONFIDENTIAL-EX1',
  },
  {
    inputs: [
      { file: 'a.pdf', widths: PDF_WIDTHS.slice(0, 3) },
      { file: 'b.pdf', widths: PDF_WIDTHS.slice(5, 9) },
    ],
    op: { mode: 'merge', order: [1, 2, 3] },
  },
  {
    inputs: [
      { file: 'a.pdf', widths: PDF_WIDTHS.slice(0, 4) },
      { file: 'b.pdf', widths: PDF_WIDTHS.slice(6, 10) },
    ],
    op: { mode: 'merge', order: [1, 2, 3] },
    watermark: 'AUDIT-2026-OK',
  },
  { inputs: [{ file: 'a.pdf', widths: PDF_WIDTHS.slice(2, 8) }], op: { mode: 'delete', file: 'a.pdf', pages: [1, 4] } },
  {
    inputs: [
      { file: 'a.pdf', widths: PDF_WIDTHS.slice(0, 3) },
      { file: 'b.pdf', widths: PDF_WIDTHS.slice(4, 7) },
      { file: 'c.pdf', widths: PDF_WIDTHS.slice(10, 14) },
    ],
    op: { mode: 'merge', order: [1, 2, 3] },
  },
  {
    inputs: [{ file: 'a.pdf', widths: PDF_WIDTHS.slice(0, 7) }],
    op: { mode: 'extract', file: 'a.pdf', pages: [6, 2, 5] },
    pageNumbers: true,
  },
  {
    inputs: [
      { file: 'a.pdf', widths: PDF_WIDTHS.slice(0, 3) },
      { file: 'b.pdf', widths: PDF_WIDTHS.slice(5, 8) },
    ],
    op: { mode: 'merge', order: [1, 2, 3] },
    pageNumbers: true,
  },
];

export function buildPdfSpecs(): BenchSpec[] {
  return PDF_PLANS.map((plan, idx) => {
    let expectedWidths: number[] = [];
    let opDesc = '';
    if (plan.op.mode === 'reorder') {
      const src = plan.inputs[0].widths;
      expectedWidths = plan.op.order.map((n) => src[n - 1]);
      opDesc = `对 ${plan.op.file} 重排页面，输出顺序为原第 ${plan.op.order.join('、')} 页`;
    } else if (plan.op.mode === 'extract') {
      const src = plan.inputs[0].widths;
      expectedWidths = plan.op.pages.map((n) => src[n - 1]);
      opDesc = `从 ${plan.op.file} 抽取第 ${plan.op.pages.join('、')} 页（保持给定先后顺序）`;
    } else if (plan.op.mode === 'delete') {
      const src = plan.inputs[0].widths;
      expectedWidths = src.filter((_, i) => !plan.op.pages!.includes(i + 1));
      opDesc = `删除 ${plan.op.file} 的第 ${plan.op.pages.join('、')} 页，保留剩余页原顺序`;
    } else {
      // 合并顺序按 prompt 中明确指定的跨文件顺序展开（下方按具体题号分支精确赋值）
      expectedWidths = [];
      if (idx === 2) {
        expectedWidths = [...plan.inputs[0].widths, ...plan.inputs[1].widths];
        opDesc = '先拼接 a.pdf 全部页面，再拼接 b.pdf 全部页面（a 在前、b 在后）';
      } else if (idx === 3) {
        expectedWidths = [...plan.inputs[1].widths, ...plan.inputs[0].widths];
        opDesc = '拼接顺序为 b.pdf 全部页面在前、a.pdf 全部页面在后（注意与文件名排序相反）';
      } else if (idx === 5) {
        expectedWidths = [...plan.inputs[0].widths, ...plan.inputs[2]!.widths, ...plan.inputs[1].widths];
        opDesc = '拼接顺序严格为 a.pdf 全部页面 → c.pdf 全部页面 → b.pdf 全部页面（不按字母序）';
      } else if (idx === 7) {
        expectedWidths = [...plan.inputs[1].widths.slice(0, 3), ...plan.inputs[0].widths];
        opDesc = '先放 b.pdf 全部 3 页，再放 a.pdf 全部 3 页';
      }
    }
    return {
      id: `bo-pdf-${String(idx + 1).padStart(2, '0')}`,
      category: 'pdf',
      title: `PDF 合并重排与水印 #${idx + 1}`,
      plugins: ['document'],
      prompt: `请在工作区对 inputs/ 下的 PDF 文件执行以下处理：${opDesc}。${plan.watermark ? `处理完成后，请为最终 PDF 添加英文水印文本「${plan.watermark}」（可使用内置 edit_pdf_pages 的 watermark 操作）。` : ''}${plan.pageNumbers ? '并开启页码标记（pageNumbers: true，形如 Page 1 / N）。' : ''}最终产物必须保存为工作区相对路径 out/final.pdf（若内置工具默认输出到 outputs/ 子目录，请将其复制或另存到 out/final.pdf）。`,
      rubric: {
        kind: 'pdf-edit',
        outRel: 'out/final.pdf',
        expectedWidths,
        ...(plan.watermark ? { watermark: plan.watermark } : {}),
        ...(plan.pageNumbers ? { pageNumbers: true } : {}),
      },
      buildInputs(caseDir: string) {
        const dir = join(caseDir, 'inputs');
        mkdirSync(dir, { recursive: true });
        return Promise.all(plan.inputs.map((inp) => makeTaggedPdf(join(dir, inp.file), inp.widths, inp.file))).then(() => {});
      },
    };
  });
}
