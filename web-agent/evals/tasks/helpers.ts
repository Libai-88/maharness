import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readText(workspace: string, path: string): string {
  try {
    // Windows PowerShell 5.1 的 Set-Content/Out-File 可能写 UTF-8 BOM；BOM 是编码标记，不是内容。
    return readFileSync(join(workspace, path), 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
}

export function bullets(text: string): number {
  return text.split('\n').filter((line) => /^\s*-\s+/.test(line)).length;
}
