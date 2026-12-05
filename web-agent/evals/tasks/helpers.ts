import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readText(workspace: string, path: string): string {
  try {
    return readFileSync(join(workspace, path), 'utf8');
  } catch {
    return '';
  }
}

export function bullets(text: string): number {
  return text.split('\n').filter((line) => /^\s*-\s+/.test(line)).length;
}
