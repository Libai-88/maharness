import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import JSZip from 'jszip';
import { createContent, readContent } from '../formats';
import plugin from '../index';
import { elements, part } from '../ooxml';
import { patchContent, patchWord } from '../patch';
import { checkWordReview, wordReviewFixture } from './word-review-fixture';

const main = 'word/document.xml';

async function withXml(bytes: Buffer, member: string, edit: (text: string) => string) {
  const zip = await JSZip.loadAsync(bytes);
  const old = await zip.file(member)!.async('string');
  const next = edit(old);
  assert.notEqual(next, old, member);
  zip.file(member, next);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const patch = (index: number, expected: string, text: string) => ({ blockId: `${main}#${index}`, expected, text });

test('Word tool publishes only verified edits and reports every skipped item', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'maharness-word-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tools = new Map();
  plugin.onLoad({
    register(value: { kind: string; tool: { name: string } }) {
      if (value.kind === 'tool') tools.set(value.tool.name, value.tool);
    },
    kernel: { rootDir: root },
    logger: { info() {} },
    config: { get: (_: string, fallback: unknown) => fallback },
  } as never);
  const source = await wordReviewFixture();
  const file = join(root, 'review.docx');
  writeFileSync(file, source);
  const read = await readContent(source, 'docx');
  const date = patch(0, '对外发布时间：6 月 12 日', '对外发布时间：7 月 19 日');
  const locked = patch(2, '只读记录：归档期限 30 天。', '只读记录：归档期限 60 天。');
  const mismatch = patch(1, '其他段落', '错误目标');
  assert.match(read.blocks[2]!.editBlockReason ?? '', /内容控件/);
  const run = (runId: string, patches: ReturnType<typeof patch>[], version = read.version) =>
    tools.get('patch_document').handler({ path: 'review.docx', version, patches }, { sandboxRoot: root, runId });
  const mixed = await run('mixed', [date, locked, mismatch]);
  assert.equal(mixed.ok, true, mixed.error);
  assert.deepEqual(mixed.data.changes, [{ blockId: date.blockId, before: date.expected, after: date.text }]);
  assert.deepEqual(
    mixed.data.skipped.map(({ blockId }: { blockId: string }) => blockId),
    [locked.blockId, mismatch.blockId],
  );
  assert.match(mixed.data.skipped[1].reason, /原文不匹配/);
  assert.deepEqual(mixed.evidence[0].value.skipped, mixed.data.skipped);
  assert.deepEqual(mixed.evidence[0].value.appliedBlockIds, [date.blockId]);
  assert.deepEqual(await checkWordReview(source, readFileSync(join(root, mixed.data.path))), {
    exactText: true,
    formatting: true,
    structure: true,
    members: true,
  });
  const skipped = await run('skipped', [locked, { ...date, text: date.expected }]);
  assert.equal(skipped.ok, true, skipped.error);
  assert.deepEqual(skipped.data.changes, []);
  assert.match(skipped.data.skipped[1].reason, /新旧原文相同/);
  assert.equal(skipped.data.path, undefined);
  assert.equal(skipped.evidence[0].artifact, undefined);
  assert.equal(skipped.evidence[0].kind, 'content');
  assert.deepEqual(skipped.evidence[0].value.appliedBlockIds, []);
  assert.deepEqual(skipped.evidence[0].value.skipped, skipped.data.skipped);
  assert.equal(existsSync(join(root, 'outputs', 'skipped')), false);
  const stale = await run('stale', [date], '0'.repeat(64));
  assert.equal(stale.ok, false);
  assert.match(stale.error, /FILE_VERSION_CONFLICT/);
  assert.equal(existsSync(join(root, 'outputs', 'stale')), false);
  assert.deepEqual(readFileSync(file), source);
  await assert.rejects(patchContent(source, 'docx', read.version, [date, locked]), /内容控件/);
});

test('Word edits preserve run boundaries; ambiguous and invalid changes are skipped', async () => {
  const plain = await createContent({ format: 'docx', paragraphs: [{ text: 'split' }, { text: 'mixed' }, { text: 'emoji' }] });
  const bytes = await withXml(plain, main, (text) =>
    text
      .replace(/<w:r><w:t[^>]*>split<\/w:t><\/w:r>/, '<w:r><w:t>ab</w:t></w:r><w:r><w:t>cd</w:t></w:r>')
      .replace(/<w:r><w:t[^>]*>mixed<\/w:t><\/w:r>/, '<w:r><w:rPr><w:b/></w:rPr><w:t>aa</w:t></w:r><w:r><w:t>ab</w:t></w:r>')
      .replace('>emoji<', '>A😀B<'),
  );
  const read = await readContent(bytes, 'docx');
  assert.deepEqual(
    read.blocks.map(({ text }) => text),
    ['abcd', 'aaab', 'A😀B'],
  );
  const result = await patchWord(bytes, read.version, [patch(0, 'abcd', 'aXd'), patch(1, 'aaab', 'aab'), patch(2, 'A😀B', 'A😺B')]);
  assert.deepEqual(
    result.changes.map(({ after }) => after),
    ['aXd', 'A😺B'],
  );
  assert.match(result.skipped[0]!.reason, /不同格式/);
  const output = await part(await JSZip.loadAsync(result.bytes!), main);
  assert.deepEqual(
    elements(output, 't').map((node) => node.textContent),
    ['aX', 'd', 'aa', 'ab', 'A😺B'],
  );
  for (const text of ['aa-ab', 'changed', 'aaab' + String.fromCharCode(10), 'aaab' + String.fromCharCode(0xd800)]) {
    const rejected = await patchWord(bytes, read.version, [patch(1, 'aaab', text)]);
    assert.equal(rejected.bytes, undefined);
    assert.equal(rejected.skipped.length, 1);
  }
});

test('Word cross-paragraph field results and tracked documents are not editable', async () => {
  const plain = await createContent({
    format: 'docx',
    paragraphs: [{ text: 'begin' }, { text: 'field result' }, { text: 'end' }, { text: 'outside' }],
  });
  const bytes = await withXml(plain, main, (text) =>
    text
      .replace(
        /<w:t[^>]*>begin<\/w:t>/,
        '<w:fldChar w:fldCharType="begin"/><w:instrText> DATE </w:instrText><w:fldChar w:fldCharType="separate"/>',
      )
      .replace(/<w:t[^>]*>end<\/w:t>/, '<w:fldChar w:fldCharType="end"/>'),
  );
  const read = await readContent(bytes, 'docx');
  assert.match(read.blocks[1]!.editBlockReason ?? '', /跨段域/);
  assert.equal(read.blocks[3]!.id, `${main}#3`);
  assert.equal(read.blocks[3]!.editBlockReason, undefined);
  const result = await patchWord(bytes, read.version, [patch(1, 'field result', 'changed'), patch(3, 'outside', 'safe')]);
  assert.equal(result.changes.length, 1);
  assert.equal(result.skipped.length, 1);
  const tracked = await withXml(plain, 'word/settings.xml', (text) => text.replace('</w:settings>', '<w:trackRevisions/></w:settings>'));
  const protectedRead = await readContent(tracked, 'docx');
  assert.equal(protectedRead.editable, false);
  assert.match(protectedRead.blocks[0]!.editBlockReason ?? '', /修订跟踪/);
  await assert.rejects(patchWord(tracked, protectedRead.version, [patch(0, 'begin', 'changed')]), /修订跟踪/);
});
