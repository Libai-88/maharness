import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HighlightResult } from 'streamdown';
import { streamdownCode } from '../lib/streamdown-code';

const LANG_DIR = resolve(process.cwd(), 'public/shiki-langs');

function highlight(code: string, language: string) {
  return new Promise<HighlightResult>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`高亮超时：${language}`)), 5000);
    const immediate = streamdownCode.highlight({ code, language, themes: ['github-light', 'github-dark'] }, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    if (immediate) {
      clearTimeout(timer);
      resolve(immediate);
    }
  });
}

describe('Shiki 语法 JSON 按需加载', () => {
  beforeAll(() => {
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const name = String(input).split('/').pop() ?? '';
      const body = readFileSync(resolve(LANG_DIR, name), 'utf8');
      return { ok: true, status: 200, json: async () => JSON.parse(body) } as Response;
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('按需加载 TypeScript 语法并产出带颜色的 token', async () => {
    const result = await highlight('const x: number = 1;', 'ts');
    const first = result.tokens[0];
    expect(first.map((token) => token.content).join('')).toBe('const x: number = 1;');
    expect(first.some((token) => Boolean(token.htmlStyle?.color))).toBe(true);
  });

  it('C++ 复合语法也能从 JSON 还原并正常高亮', async () => {
    const result = await highlight('int main() { return 0; }', 'c++');
    expect(streamdownCode.supportsLanguage?.('c++')).toBe(true);
    const first = result.tokens[0];
    expect(first.map((token) => token.content).join('')).toBe('int main() { return 0; }');
    expect(first.some((token) => Boolean(token.htmlStyle?.color))).toBe(true);
  });
});
