import { VIEW_SCHEMA_VERSION } from '../../contracts/ui';
import type { ReadResult } from './index';
import { compileRecipe } from '../present/compile';
import { validateViewPayload } from '../present/validate';

const MAX_REVIEW_PREVIEW_CHARS = 4000;

export function readFileView(result: ReadResult) {
  const preview = result.text.slice(0, MAX_REVIEW_PREVIEW_CHARS);
  const truncated = result.text.length > preview.length || result.truncated;
  const compiled = compileRecipe('review', {
    title: result.path,
    files: [{ path: result.path, status: 'clean' }],
    summary: `第 ${result.startLine}–${result.endLine} 行，共 ${result.totalLines} 行`,
    ...(truncated ? { note: `预览已截断，当前显示读取片段的前 ${preview.length} 个字符。` } : {}),
  });
  compiled.spec.elements.root?.children?.push('preview');
  compiled.spec.elements.preview = {
    type: 'Text',
    props: { content: preview, variant: 'mono' },
  };
  const payload = {
    v: VIEW_SCHEMA_VERSION,
    spec: compiled.spec,
    meta: {
      generatedBy: 'tool' as const,
      createdAt: Date.now(),
      sourceName: 'read_file',
      ...(truncated ? { truncated: true } : {}),
    },
  };
  return validateViewPayload(payload).length === 0 ? payload : undefined;
}
