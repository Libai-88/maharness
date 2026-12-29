/**
 * 内置 RapidOCR 模型清单、状态检查与显式下载/导入（严格 SHA-256 校验）。
 * 模型来源：RapidAI 官方 ModelScope 仓库 v3.10.0（Apache-2.0，国内直链可达）。
 * 哈希取自 RapidAI/RapidOCR 官方 default_models.yaml；字典哈希由官方 URL 实测固定。
 */
import { statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

interface ModelFileSpec {
  name: string;
  url: string;
  sha256: string;
  bytes: number;
}

const BASE = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0';

export const BUILTIN_OCR_FILES: readonly ModelFileSpec[] = [
  {
    name: 'ch_PP-OCRv4_det_mobile.onnx',
    url: `${BASE}/onnx/PP-OCRv4/det/ch_PP-OCRv4_det_mobile.onnx`,
    sha256: 'd2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9',
    bytes: 4_745_517,
  },
  {
    name: 'ch_ppocr_mobile_v2.0_cls_mobile.onnx',
    url: `${BASE}/onnx/PP-OCRv4/cls/ch_ppocr_mobile_v2.0_cls_mobile.onnx`,
    sha256: 'e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c',
    bytes: 585_532,
  },
  {
    name: 'ch_PP-OCRv4_rec_mobile.onnx',
    url: `${BASE}/onnx/PP-OCRv4/rec/ch_PP-OCRv4_rec_mobile.onnx`,
    sha256: '48fc40f24f6d2a207a2b1091d3437eb3cc3eb6b676dc3ef9c37384005483683b',
    bytes: 10_857_958,
  },
  {
    name: 'ppocr_keys_v1.txt',
    url: `${BASE}/paddle/PP-OCRv4/rec/ch_PP-OCRv4_rec_mobile/ppocr_keys_v1.txt`,
    sha256: '28b2362ad4ab2dc38769aa72feb535e3a9ddb3fd2a7585a05920e6393b1dc7f7',
    bytes: 26_249,
  },
] as const;

export const OCR_MODEL_DOWNLOAD_BYTES = BUILTIN_OCR_FILES.reduce((sum, f) => sum + f.bytes, 0);

export interface OcrModelFileState {
  name: string;
  present: boolean;
  size: number;
  expectedBytes: number;
}

export interface OcrModelStatus {
  installed: boolean;
  modelDir: string;
  totalBytes: number;
  downloadBytes: number;
  missing: string[];
  files: OcrModelFileState[];
}

/** 只删除 4 个已知模型/字典文件名，绝不递归删除目录（保护自定义目录里的其它用户文件）。 */
export async function uninstallBuiltinOcrModels(targetDir: string): Promise<OcrModelStatus> {
  const dir = resolve(targetDir);
  await Promise.all(BUILTIN_OCR_FILES.map((spec) => rm(join(dir, spec.name), { force: true })));
  return inspectOcrModels(dir);
}

/** 快速检查文件存在且字节数与官方一致（同步 stat，下载/导入时已做 SHA-256 全量校验）。 */
export function inspectOcrModels(modelDir: string): OcrModelStatus {
  const dir = resolve(modelDir);
  const files: OcrModelFileState[] = [];
  for (const spec of BUILTIN_OCR_FILES) {
    const st = statSync(join(dir, spec.name), { throwIfNoEntry: false });
    const size = st?.isFile() ? st.size : 0;
    files.push({ name: spec.name, present: size === spec.bytes, size, expectedBytes: spec.bytes });
  }
  const missing = files.filter((f) => !f.present).map((f) => f.name);
  return {
    installed: missing.length === 0,
    modelDir: dir,
    totalBytes: files.reduce((s, f) => s + f.size, 0),
    downloadBytes: OCR_MODEL_DOWNLOAD_BYTES,
    missing,
    files,
  };
}

async function verifyFileHash(filePath: string, spec: ModelFileSpec): Promise<string> {
  const content = await readFile(filePath);
  const digest = createHash('sha256').update(content).digest('hex');
  if (digest !== spec.sha256) throw new Error(`模型 ${spec.name} SHA-256 校验失败（期望 ${spec.sha256}，实际 ${digest}）`);
  return digest;
}

async function fetchToFile(spec: ModelFileSpec, dest: string, signal?: AbortSignal): Promise<void> {
  const timeout = AbortSignal.timeout(180_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetch(spec.url, { signal: combined, redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`下载模型 ${spec.name} 失败：HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), createWriteStream(dest, { flags: 'wx' }));
}

async function installOne(spec: ModelFileSpec, targetDir: string, sourceDir: string | undefined, signal?: AbortSignal): Promise<void> {
  const finalPath = join(targetDir, spec.name);
  const existing = await stat(finalPath).catch(() => null);
  if (existing?.isFile() && existing.size === spec.bytes) {
    await verifyFileHash(finalPath, spec);
    return;
  }
  const part = join(targetDir, `.${spec.name}.${process.pid}.${Date.now()}.part`);
  try {
    if (sourceDir) {
      await copyFile(join(sourceDir, spec.name), part);
    } else {
      await fetchToFile(spec, part, signal);
    }
    await verifyFileHash(part, spec);
    await rm(finalPath, { force: true });
    await rename(part, finalPath);
  } finally {
    await rm(part, { force: true }).catch(() => undefined);
  }
}

/**
 * 显式安装内置 OCR 模型（只在用户点击/管理员调用时触发，绝不静默下载）。
 * 若传入 sourceDir 则从本地目录导入（同样强制官方 SHA-256 校验）；否则从 ModelScope 下载。
 * 所有临时 .part 文件写完后原子 rename，失败不会残留半截 .onnx。
 */
export async function installBuiltinOcrModels(modelDir: string, sourceDir?: string, signal?: AbortSignal): Promise<OcrModelStatus> {
  const target = resolve(modelDir);
  const fromLocal = sourceDir?.trim() ? resolve(sourceDir.trim()) : undefined;
  await mkdir(target, { recursive: true });
  for (const spec of BUILTIN_OCR_FILES) {
    signal?.throwIfAborted();
    await installOne(spec, target, fromLocal, signal);
  }
  return inspectOcrModels(target);
}
