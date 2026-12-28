import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeDocumentValidation, validateDocumentBytes } from '../batch-validate';

describe('文档批量格式体检', () => {
  test('识别空文件、非法 JSON、CSV 列数不一致与 Office/PDF 文件头', () => {
    const empty = validateDocumentBytes('a.md', Buffer.from('   '));
    assert.equal(empty.ok, false);
    assert.equal(empty.issues[0].code, 'EMPTY');
    const badJson = validateDocumentBytes('a.json', Buffer.from('{oops'));
    assert.equal(badJson.issues[0].code, 'INVALID_JSON');
    const badCsv = validateDocumentBytes('a.csv', Buffer.from('a,b\n1,2\n3\n'));
    assert.equal(badCsv.issues[0].code, 'COLUMN_MISMATCH');
    const badZip = validateDocumentBytes('a.docx', Buffer.from('not a zip'));
    assert.equal(badZip.issues[0].code, 'BAD_MAGIC');
    const badPdf = validateDocumentBytes('a.pdf', Buffer.from('nope'));
    assert.equal(badPdf.issues[0].code, 'BAD_MAGIC');
  });

  test('汇总通过/失败数量与总字节数', () => {
    const items = [
      validateDocumentBytes('ok.md', Buffer.from('# 标题\n正文')),
      validateDocumentBytes('ok.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])),
      validateDocumentBytes('ok.pdf', Buffer.from('%PDF-1.7\n...')),
      validateDocumentBytes('bad.csv', Buffer.from('a,b\n1\n')),
    ];
    const report = summarizeDocumentValidation(items);
    assert.equal(report.checked, 4);
    assert.equal(report.passed, 3);
    assert.equal(report.failed, 1);
    assert.equal(
      report.totalBytes,
      items.reduce((sum, item) => sum + item.bytes, 0),
    );
  });
});
