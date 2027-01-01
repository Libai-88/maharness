import type { CodeHighlighterPlugin, HighlightOptions, HighlightResult } from 'streamdown';
import type { HighlighterCore } from 'shiki/core';

// 语言语法定义在构建前由 scripts/build-shiki-langs.mjs 预生成为按需拉取的 JSON
//（public/shiki-langs/<id>.json），保持全部语言离线可用，同时不把这些数据计入 JS chunk。
const LANGUAGES = new Set([
  'typescript',
  'tsx',
  'javascript',
  'jsx',
  'json',
  'css',
  'html',
  'markdown',
  'python',
  'bash',
  'shellscript',
  'yaml',
  'sql',
  'diff',
  'go',
  'rust',
  'java',
  'c',
  'cpp',
  'csharp',
  'php',
  'ruby',
  'swift',
  'kotlin',
  'docker',
  'xml',
  'toml',
  'ini',
  'powershell',
]);

const ALIASES: Record<string, string> = {
  ts: 'typescript',
  js: 'javascript',
  sh: 'bash',
  shell: 'shellscript',
  yml: 'yaml',
  md: 'markdown',
  py: 'python',
  'c++': 'cpp',
  'c#': 'csharp',
  ps1: 'powershell',
};

const THEMES = ['github-light', 'github-dark'] as const;
const cache = new Map<string, HighlightResult>();
const languageData = new Map<string, Promise<{ deps?: string[]; regs: unknown[] }>>();
const loadedModules = new Set<string>();
const loadingModules = new Map<string, Promise<void>>();
let highlighterPromise: Promise<HighlighterCore> | null = null;

function getHighlighter() {
  highlighterPromise ??= Promise.all([
    import('shiki/core'),
    import('shiki/engine/javascript'),
    import('shiki/themes/github-light.mjs'),
    import('shiki/themes/github-dark.mjs'),
  ]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }, light, dark]) =>
    createHighlighterCore({
      themes: [light.default, dark.default],
      langs: [],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    }),
  );
  return highlighterPromise;
}

function loadLanguageData(language: string) {
  let pending = languageData.get(language);
  if (!pending) {
    const url = `${import.meta.env.BASE_URL}shiki-langs/${language}.json`;
    pending = fetch(url).then((response) => {
      if (!response.ok) throw new Error(`加载语法定义失败：${language}（HTTP ${response.status}）`);
      return response.json() as Promise<{ deps?: string[]; regs: unknown[] }>;
    });
    languageData.set(language, pending);
    pending.catch(() => languageData.delete(language));
  }
  return pending;
}

async function ensureLanguage(highlighter: HighlighterCore, language: string) {
  if (loadedModules.has(language)) return;
  const pending = loadingModules.get(language);
  if (pending) return pending;
  const task = (async () => {
    const payload = await loadLanguageData(language);
    for (const dep of payload.deps ?? []) await ensureLanguage(highlighter, dep);
    await highlighter.loadLanguage(payload.regs as never);
    loadedModules.add(language);
  })();
  loadingModules.set(language, task);
  try {
    await task;
  } finally {
    loadingModules.delete(language);
  }
}

function resolveLanguage(language: string) {
  const key = language.trim().toLowerCase();
  return ALIASES[key] ?? key;
}

export const streamdownCode: CodeHighlighterPlugin = {
  name: 'shiki',
  type: 'code-highlighter',
  getSupportedLanguages: () => [...LANGUAGES, 'text'],
  getThemes: () => [...THEMES],
  supportsLanguage: (language) => {
    const key = resolveLanguage(language);
    return key === 'text' || key === 'plaintext' || LANGUAGES.has(key);
  },
  highlight({ code, language, themes, isIncomplete }: HighlightOptions, callback?: (result: HighlightResult) => void) {
    const key = `${resolveLanguage(language)}\0${themes[0]}\0${themes[1]}\0${code}`;
    const cached = cache.get(key);
    if (cached) return cached;

    void getHighlighter()
      .then(async (highlighter) => {
        const requested = resolveLanguage(language);
        const hasLanguage = LANGUAGES.has(requested);
        if (hasLanguage) await ensureLanguage(highlighter, requested);
        const result = highlighter.codeToTokens(code, {
          lang: hasLanguage && loadedModules.has(requested) ? requested : 'text',
          themes: { light: themes[0] as never, dark: themes[1] as never },
        });
        if (!isIncomplete) cache.set(key, result);
        callback?.(result);
      })
      .catch(() => undefined);

    return null;
  },
};
