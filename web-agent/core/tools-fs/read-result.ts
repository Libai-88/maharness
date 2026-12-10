import { relative } from 'node:path';
import type { ReadResult } from './index';
import { readFileView } from './file-review';

export function buildReadResult(
  file: string,
  sandboxRoot: string,
  size: number,
  version: string,
  encoding: string,
  slice: { text: string; startLine: number; endLine: number; totalLines: number; nextOffset?: number },
  lineNumbers: boolean,
): ReadResult {
  return {
    version,
    text: lineNumbers
      ? slice.text
          .split('\n')
          .map((line, index) => `${slice.startLine + index}: ${line}`)
          .join('\n')
      : slice.text,
    encoding,
    isBinary: false,
    size,
    path: relative(sandboxRoot, file),
    truncated: slice.nextOffset ? true : undefined,
    totalLines: slice.totalLines,
    startLine: slice.startLine,
    endLine: slice.endLine,
    nextOffset: slice.nextOffset,
  };
}

export function readResult(result: ReadResult, review: boolean) {
  const view = review ? readFileView(result) : undefined;
  return {
    ok: true as const,
    data: result,
    evidence: [{ kind: 'file' as const, label: `已读取 ${result.path}`, ref: result.path }],
    ...(view ? { view } : {}),
  };
}
