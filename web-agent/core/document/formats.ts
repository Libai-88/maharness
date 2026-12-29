/**
 * core/document/formats.ts —— 文档能力的对外入口（外观层）。
 *
 * 实现按职责拆在相邻文件里：ooxml（包与 XML 原语）、read（读取）、create（生成）、patch（定点修改）。
 * 这里只保留版本号、任务分发和再导出，保证既有 `from './formats'` 的调用方不用改动。
 */
import type { CreateSpec } from './create';
import type { Patch } from './patch';
import { createContent } from './create';
import { patchContent, patchWord } from './patch';
import { readContent } from './read';

export { block, readContent, versionOf } from './read';
export { createContent } from './create';
export { patchContent } from './patch';
export type { CreateSpec } from './create';
export type { Patch, WordPatchResult } from './patch';

export function normalizePartType<T extends string>(type: T, format: string): T {
  return (format === 'docx' && type === 'section' ? 'paragraph' : type) as T;
}

export async function documentJob(job: Record<string, unknown>) {
  const bytes = job.bytes ? Buffer.from(job.bytes as Uint8Array) : Buffer.alloc(0);
  if (job.action === 'create') return createContent(job.spec as CreateSpec);
  if (job.action === 'patch-word') return patchWord(bytes, String(job.version), job.patches as Patch[]);
  if (job.action === 'patch') return patchContent(bytes, String(job.format), String(job.version), job.patches as Patch[]);
  if (job.action === 'pdf-edit') {
    const { editPdfBytes } = await import('./pdf-pages');
    return editPdfBytes(job.files as { bytes: Uint8Array; pages?: string }[], job.spec as never);
  }
  if (job.action === 'recalc-xlsx') {
    const { recalculateXlsx } = await import('./xlsx-recalc');
    return recalculateXlsx(bytes);
  }
  if (job.action === 'pdf-template') {
    const { renderPdfTemplate } = await import('./pdf-template');
    return renderPdfTemplate(job.spec as import('./pdf-template').PdfTemplateRequest, job.fontData as Uint8Array);
  }
  if (job.action === 'validate-office') {
    const { validateOffice } = await import('./validate-office');
    return validateOffice(bytes, String(job.format), (job.options ?? {}) as never);
  }
  return readContent(bytes, String(job.format), job as { offset?: number; limit?: number; pages?: number[] });
}
