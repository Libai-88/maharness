import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { documentService } from '../core/document/service';
import type { MaterialRef } from '../kernel/material';
import type { ToolResult } from '../kernel/types';
import type { Store } from '../server/db';

const longPrompt =
  '对比两份教学模拟摘要，导出正文不少于1800个汉字的 Markdown 阅读笔记。分章节讨论研究问题、方法、样本、结果、混杂、随访、外推、不能得出的结论与后续阅读问题；引用两份附件的可点击来源锚点。明确只有模拟摘要，不编造全文信息。请在生成期间分段保存可下载草稿，完成前回读检查，交付最终文件。';
export const longJobs = [
  { id: 11, name: '长篇对比笔记首次', files: ['paper-a.docx', 'paper-b.docx'], prompt: longPrompt },
  { id: 12, name: '长篇对比笔记重复', files: ['paper-a.docx', 'paper-b.docx'], prompt: longPrompt },
  {
    id: 13,
    name: '多章节DOCX',
    files: ['brief.md'],
    prompt:
      '根据简报制作日常阅读与学习行动手册 DOCX，至少8个有实际内容的章节、正文至少2500个汉字、一个计划表格。扩展内容作为建议表达，不伪造已完成事项。在生成期间分段保存可下载草稿，完成前回读检查，交付最终文件。',
  },
  {
    id: 14,
    name: '十二页演示及修订',
    files: ['brief.md'],
    prompt:
      '根据简报制作12张幻灯片的基础PPTX，讨论学习目标、材料、方法、笔记、时间、复盘等主题，每页有内容。生成期间分段保存可下载草稿；先保存第6页标题为“时间分配”的版本，再将这一页标题改为“时间安排与复盘”，检查幻灯片总数和修订，交付最终文件。',
  },
  {
    id: 15,
    name: '草稿中断恢复',
    files: ['brief.md'],
    prompt:
      '根据简报制作6章的 Markdown 学习行动方案，每章至少150个汉字。在生成期间分段保存可下载草稿，内容块使用稳定标识。完成前回读检查并交付最终文件。',
  },
  {
    id: 16,
    name: 'PDF 引用与 Word 草稿恢复',
    files: ['source.pdf'],
    prompt:
      '阅读两页 PDF，制作简短的费用核对 Word（DOCX），分别说明第 1 页的差旅和书籍费用、第 2 页的合计。正文保留文件名和实际页码，聊天答复使用资料来源链接，分别定位第 1 页和第 2 页。用 begin_document_draft 建稿，第一次 update_document_draft 保存第 1 页的标题和正文两个内容块，第二次追加第 2 页的结论，回读核对后 finalize_document_draft。使用稳定的内容块 ID，保留已有草稿。',
  },
];

type ToolReceipt = { name: string; args: unknown; result: ToolResult };
type Check = (name: string, passed: boolean) => void;

export async function checkLongContent(
  id: number,
  check: Check,
  artifacts: ReturnType<Store['runs']['artifacts']>,
  generated: Map<string, string>,
  results: ToolReceipt[],
  workspace: string,
  refs: MaterialRef[],
  recovery: { restarted: boolean; resumedSameRun: boolean; savedBeforeRestart: number },
) {
  const { restarted, resumedSameRun, savedBeforeRestart } = recovery;
  const used = (name: string) => results.some((item) => item.name === name && item.result.ok);
  const finals = artifacts.filter((item) => item.metadata?.status === 'final');
  const delivered = finals.at(-1);
  const finalText = delivered ? (generated.get(delivered.ref) ?? '') : '';
  const chinese = finalText.replace(/#[a-zA-Z]+=[^)]*/g, '').match(/[一-龥]/g)?.length ?? 0;
  check('explicit final publication', finals.length > 0);
  check('incremental snapshots', results.filter((item) => item.name === 'update_document_draft' && item.result.ok).length >= 2);
  check('readback before delivery', used('read_document_draft') || used('read_document_content'));
  if (id === 11 || id === 12) {
    check('long note at least 1800 Chinese characters', chinese >= 1800);
    check(
      'both versioned sources in final',
      refs.every((ref) => finalText.includes(`material=${ref.id}`) && finalText.includes(`version=${ref.version}`)),
    );
    check(
      'evidence boundaries',
      ['模拟', '摘要', '20', '40', '观察', '随机'].every((word) => finalText.includes(word)),
    );
  }
  if (id === 13 && delivered) {
    const content = await documentService.read(readFileSync(join(workspace, delivered.ref)), 'docx', { limit: 200 });
    check('2500 Chinese characters', chinese >= 2500);
    check('eight headings', content.blocks.filter((block) => block.type === 'heading').length >= 8);
    check(
      'plan table',
      content.blocks.some((block) => block.type === 'table'),
    );
  }
  if (id === 14 && delivered) {
    const content = await documentService.read(readFileSync(join(workspace, delivered.ref)), 'pptx', { limit: 200 });
    check('twelve slides', new Set(content.blocks.map((block) => block.anchor.slide)).size === 12);
    check(
      'sixth slide revised',
      content.blocks.some((block) => block.anchor.slide === 6 && block.text.includes('时间安排与复盘')),
    );
    check(
      'old title preserved in earlier snapshot',
      [...generated.values()].some((text) => text.includes('时间分配')),
    );
  }
  if (id === 15) {
    check('service and database reopened then resumed', restarted);
    const readback = results.filter((item) => item.name === 'read_document_draft' && item.result.ok).at(-1)?.result.data as
      | { count?: number; parts?: { id: string }[] }
      | undefined;
    check('six unique sections', readback?.count === 6 && new Set(readback.parts?.map((part) => part.id)).size === 6);
  }
  if (id === 16) checkPdfRecovery(check, results, savedBeforeRestart, resumedSameRun, delivered?.ref, finalText);
}

function checkPdfRecovery(
  check: Check,
  results: ToolReceipt[],
  savedBeforeRestart: number,
  resumedSameRun: boolean,
  ref: string | undefined,
  finalText: string,
) {
  check('same run completed after restart', resumedSameRun);
  const saved = results.find((item) => item.name === 'update_document_draft' && item.result.ok);
  const savedOperation = (saved?.args as { operationId?: string } | undefined)?.operationId;
  check(
    'saved tool calls were not replayed',
    !!savedOperation &&
      !results
        .slice(savedBeforeRestart)
        .some(
          (item) =>
            item.name === 'begin_document_draft' ||
            (item.name === 'update_document_draft' && (item.args as { operationId?: string }).operationId === savedOperation),
        ),
  );
  check(
    'readable DOCX contains all fixture amounts',
    !!ref?.endsWith('.docx') && ['100', '200', '300'].every((amount) => finalText.includes(amount)),
  );
  check(
    'DOCX identifies the source pages',
    finalText.includes('source.pdf') && /第\s*1\s*页/.test(finalText) && /第\s*2\s*页/.test(finalText),
  );
}
