import { Worker } from 'node:worker_threads';
import { fork } from 'node:child_process';
import type { RichDocumentContent } from './read';
export type { DocumentContent } from '../../kernel/core-sdk/content';
import { ExecutionPool } from '../../kernel/core-sdk/runtime';
import type { CreateSpec, Patch, WordPatchResult } from './formats';
import type { PdfEditSpec, PdfSourceInput } from './pdf-pages';
import type { DeepValidateOptions, ValidationIssue } from './validate-rules';
import type { OcrModelStatus } from './ocr-models';
import type { XlsxRecalcResult } from './xlsx-recalc';
import type { PdfTemplateRequest, PdfTemplateOutput } from './pdf-template';
import { inspectOcrModels, installBuiltinOcrModels, uninstallBuiltinOcrModels } from './ocr-models';
import { closeBuiltinOcr, getBuiltinOcrRuntime, type OcrRuntimeStatus } from './ocr-host';
const workers = new ExecutionPool(2);

export interface DocumentService {
  patchWord(bytes: Buffer, version: string, patches: Patch[], signal?: AbortSignal): Promise<WordPatchResult>;
  read(
    bytes: Uint8Array,
    format: string,
    options?: { offset?: number; limit?: number; pages?: number[]; blockId?: string },
    signal?: AbortSignal,
  ): Promise<RichDocumentContent>;
  create(spec: CreateSpec, signal?: AbortSignal): Promise<Buffer>;
  patch(bytes: Uint8Array, format: string, version: string, patches: Patch[], signal?: AbortSignal): Promise<Buffer>;
  editPdf(files: PdfSourceInput[], spec: PdfEditSpec, signal?: AbortSignal): Promise<{ bytes: Buffer; pageCount: number }>;
  recalcXlsx(bytes: Uint8Array, signal?: AbortSignal): Promise<XlsxRecalcResult>;
  renderPdfTemplate(spec: PdfTemplateRequest, fontData: Uint8Array, signal?: AbortSignal): Promise<PdfTemplateOutput>;
  validateOffice(
    bytes: Uint8Array,
    format: string,
    options?: DeepValidateOptions,
    signal?: AbortSignal,
  ): Promise<{ issues: ValidationIssue[]; warnings: ValidationIssue[] }>;
  ocrStatus?(modelDir: string): OcrModelStatus;
  installOcrModels?(modelDir: string, sourceDir?: string): Promise<OcrModelStatus>;
  ocrRuntimeStatus?(): OcrRuntimeStatus;
  stopOcrProcess?(): OcrRuntimeStatus;
  uninstallOcrModels?(modelDir: string): Promise<OcrModelStatus>;
}
export async function workerJob<T>(job: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const release = await workers.acquire('document', signal);
  try {
    return await new Promise<T>((resolve, reject) => {
      // PDF.js native canvas bindings cannot be safely terminated inside a worker thread;
      // pure-JS pdf-lib / OOXML checks run in worker threads safely.
      const pdf = job.format === 'pdf' && (job.action === 'read' || job.action === undefined);
      const worker = pdf
        ? fork(new URL('./pdf-process.mjs', import.meta.url), [], {
            execArgv: ['--max-old-space-size=256'],
            serialization: 'advanced',
            stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
          })
        : new Worker(new URL('./worker.mjs', import.meta.url), {
            workerData: job,
            execArgv: [],
            resourceLimits: { maxOldGenerationSizeMb: 256 },
          });
      let finished = false;
      const finish = (error?: Error, value?: T) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if ('terminate' in worker) void worker.terminate();
        else worker.kill();
        if (error) reject(error);
        else resolve(value as T);
      };
      const abort = () => finish(new Error('文档处理已取消'));
      const timer = setTimeout(() => finish(new Error('文档处理超时')), 120_000);
      signal?.addEventListener('abort', abort, { once: true });
      worker.once('message', (message: { error?: string; result: T }) =>
        finish(message.error ? new Error(message.error) : undefined, message.result),
      );
      worker.once('error', (error) => finish(error));
      worker.once('exit', (code) => {
        if (!finished) finish(new Error(`文档工作线程提前退出（${code}）`));
      });
      if ('send' in worker) {
        worker.stderr?.resume();
        worker.send(job);
      }
      if (signal?.aborted) abort();
    });
  } finally {
    release();
  }
}
export const documentService: DocumentService = {
  patchWord: async (bytes, version, patches, signal) => {
    const result = await workerJob<WordPatchResult>({ action: 'patch-word', bytes, version, patches }, signal);
    return result.bytes ? { ...result, bytes: Buffer.from(result.bytes) } : result;
  },
  read: (bytes, format, options, signal) => workerJob({ action: 'read', bytes, format, ...options }, signal),
  create: async (spec, signal) => Buffer.from(await workerJob<Uint8Array>({ action: 'create', spec }, signal)),
  patch: async (bytes, format, version, patches, signal) =>
    Buffer.from(await workerJob<Uint8Array>({ action: 'patch', bytes, format, version, patches }, signal)),
  editPdf: async (files, spec, signal) => {
    const result = await workerJob<{ bytes: Uint8Array; pageCount: number }>({ action: 'pdf-edit', files, spec }, signal);
    return { ...result, bytes: Buffer.from(result.bytes) };
  },
  validateOffice: (bytes, format, options, signal) =>
    workerJob({ action: 'validate-office', bytes, format, options: options ?? {} }, signal),
  recalcXlsx: async (bytes, signal) => {
    const res = await workerJob<{ bytes: Uint8Array; report: XlsxRecalcResult['report'] }>({ action: 'recalc-xlsx', bytes }, signal);
    return { bytes: Buffer.from(res.bytes), report: res.report };
  },
  renderPdfTemplate: async (spec, fontData, signal) => {
    const res = await workerJob<PdfTemplateOutput>({ action: 'pdf-template', spec, fontData }, signal);
    return { bytes: Buffer.from(res.bytes), report: res.report };
  },
  ocrStatus: (modelDir) => inspectOcrModels(modelDir),
  installOcrModels: (modelDir, sourceDir) => installBuiltinOcrModels(modelDir, sourceDir),
  ocrRuntimeStatus: () => getBuiltinOcrRuntime(),
  stopOcrProcess: () => {
    closeBuiltinOcr();
    return getBuiltinOcrRuntime();
  },
  uninstallOcrModels: async (modelDir) => {
    closeBuiltinOcr();
    return uninstallBuiltinOcrModels(modelDir);
  },
};
