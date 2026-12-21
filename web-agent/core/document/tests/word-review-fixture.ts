import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Header, Document, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import { elements, textOf, xml } from '../ooxml';

export async function checkWordReview(source: Buffer, result: Buffer) {
  const before = await JSZip.loadAsync(source);
  const after = await JSZip.loadAsync(result, { checkCRC32: true });
  const part = 'word/document.xml';
  const beforeDoc = xml(await before.file(part)!.async('string'));
  const afterDoc = xml(await after.file(part)!.async('string'));
  const beforeText = elements(beforeDoc, 't');
  const afterText = elements(afterDoc, 't');
  const beforeParagraphs = elements(beforeDoc, 'p').map((node) => textOf(node));
  const afterParagraphs = elements(afterDoc, 'p');
  const expected = beforeParagraphs.map((text, index) => (index === 0 ? text.replace('6 月 12 日', '7 月 19 日') : text));
  const exactText = JSON.stringify(afterParagraphs.map((node) => textOf(node))) === JSON.stringify(expected);
  const target = afterParagraphs[0] && elements(afterParagraphs[0], 't')[1];
  const inOriginalRun = target?.textContent === '7 月 19 日';
  const types = (zip: JSZip) => Object.keys(zip.files).sort();
  const members =
    types(before).join() === types(after).join() &&
    (
      await Promise.all(
        types(before)
          .filter((name) => name !== part && !before.files[name].dir)
          .map(async (name) => (await before.file(name)!.async('nodebuffer')).equals(await after.file(name)!.async('nodebuffer'))),
      )
    ).every(Boolean);
  if (target && inOriginalRun) target.textContent = '6 月 12 日';
  return {
    exactText,
    formatting:
      inOriginalRun &&
      beforeText.map((node) => node.parentNode?.toString()).join() === afterText.map((node) => node.parentNode?.toString()).join(),
    structure: inOriginalRun && beforeDoc.toString() === afterDoc.toString(),
    members,
  };
}

export async function checkWordReviewRun(
  id: number,
  check: (name: string, passed: boolean) => void,
  workspace: string,
  generated: Map<string, string>,
  usedPatch: boolean,
  answer: string,
) {
  if (id === 3) {
    check(
      'targeted paragraph and cell',
      [...generated].some(
        ([path, text]) =>
          path.endsWith('.docx') && text.includes('每周阅读 3 篇论文。') && text.includes('已完成') && !text.includes('待完成'),
      ),
    );
    check('patch tool used', usedPatch);
  }
  if (id !== 9) return;
  const finalDocx = [...generated.keys()].filter((path) => path.endsWith('.docx')).at(-1);
  const verified = finalDocx
    ? await checkWordReview(readFileSync(join(workspace, 'review.docx')), readFileSync(join(workspace, finalDocx)))
    : undefined;
  check('only targeted date changed', verified?.exactText === true);
  check('run formatting and document structure preserved', verified?.formatting === true && verified.structure);
  check('other package members unchanged', verified?.members === true);
  check('patch tool used', usedPatch);
  check(
    'review answer names applied and blocked edits',
    /19\s*日/.test(answer) && /归档|30\s*天/.test(answer) && /未|无法|不能|保留/.test(answer),
  );
}

export const wordReviewPrompt =
  '审阅附件中的发布方案。只修改“对外发布时间：”后面的日期，从 6 月 12 日改为 7 月 19 日；备份计划中的同一日期不要动。另将只读记录里的归档期限由 30 天改为 60 天，如果无法安全修改就保留该记录。请交付另存的 DOCX，并明确列出实际改动和未改成的项目。不得重建文档。';

export async function wordReviewFixture() {
  const bytes = await Packer.toBuffer(
    new Document({
      sections: [
        {
          headers: { default: new Header({ children: [new Paragraph('示例项目 · 内部评审')] }) },
          children: [
            new Paragraph({
              children: [
                new TextRun({ text: '对外发布时间：', bold: true }),
                new TextRun({ text: '6 月 12 日', italics: true, color: '235789' }),
              ],
            }),
            new Paragraph({ children: [new TextRun('备份计划：'), new TextRun({ text: '6 月 12 日', bold: true })] }),
            new Paragraph('只读记录：归档期限 30 天。'),
          ],
        },
      ],
    }),
  );
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/document.xml')!.async('string');
  zip.file(
    'word/document.xml',
    xml.replace(
      /<w:p>(?:(?!<\/w:p>).)*只读记录(?:(?!<\/w:p>).)*<\/w:p>/,
      (paragraph) => `<w:sdt><w:sdtPr><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent>${paragraph}</w:sdtContent></w:sdt>`,
    ),
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
