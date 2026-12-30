// ui/src/chat/composer-storage.ts —— 输入框纯函数：草稿/历史本地持久化与斜杠命令模糊匹配
//
// 对齐 Claude Code / ChatGPT 的输入体验：
// - 草稿按 sessionKey 隔离（A 会话未发文字绝不串进 B 会话），localStorage 持久化防刷新丢失；
// - 历史记录跨刷新保留（最多 50 条），草稿最多保留最近 50 个会话、单条 16,000 字以内；
// - 所有 localStorage 访问 try/catch 容错（隐私模式/配额满只退化内存态，不抛错打断输入）。
import type { CommandInfo } from '../types';

const DRAFT_STORAGE_KEY = 'maharness.composer.drafts.v1';
const HISTORY_STORAGE_KEY = 'maharness.composer.history.v1';
const MAX_DRAFTS = 50;
const MAX_DRAFT_CHARS = 16_000;
const MAX_HISTORY = 50;
const MAX_HISTORY_ITEM_CHARS = 8_000;
const NEW_SESSION_DRAFT_KEY = '__new__';

interface DraftEntry {
  k: string;
  v: string;
  t: number;
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function draftStorageKey(sessionKey?: string): string {
  return sessionKey || NEW_SESSION_DRAFT_KEY;
}

function readDraftMap(): DraftEntry[] {
  const raw = parseJson<DraftEntry[]>(safeStorage()?.getItem(DRAFT_STORAGE_KEY) ?? null);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item) => item && typeof item.k === 'string' && typeof item.v === 'string' && typeof item.t === 'number');
}

function writeDraftMap(entries: DraftEntry[]): void {
  const storage = safeStorage();
  if (!storage) return;
  const trimmed = entries.slice(0, MAX_DRAFTS);
  try {
    storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    try {
      storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(trimmed.slice(0, 20)));
    } catch {
      /* 配额满时保留内存草稿即可 */
    }
  }
}

export function readDraft(sessionKey?: string): string {
  const key = draftStorageKey(sessionKey);
  return readDraftMap().find((entry) => entry.k === key)?.v ?? '';
}

export function writeDraft(sessionKey: string | undefined, text: string): void {
  const key = draftStorageKey(sessionKey);
  const rest = readDraftMap().filter((entry) => entry.k !== key);
  if (!text) {
    writeDraftMap(rest);
    return;
  }
  const entry: DraftEntry = { k: key, v: text.slice(0, MAX_DRAFT_CHARS), t: Date.now() };
  writeDraftMap([entry, ...rest].sort((a, b) => b.t - a.t));
}

export function readHistory(): string[] {
  const raw = parseJson<unknown[]>(safeStorage()?.getItem(HISTORY_STORAGE_KEY) ?? null);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, MAX_HISTORY);
}

export function writeHistory(list: string[]): void {
  const storage = safeStorage();
  if (!storage) return;
  try {
    storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(list.slice(0, MAX_HISTORY).map((item) => item.slice(0, MAX_HISTORY_ITEM_CHARS))));
  } catch {
    /* 忽略存储异常 */
  }
}

/** 非历史浏览状态下，仅当输入为空或光标位于首行时才允许 ↑ 唤起历史（多行编辑不被劫持）。 */
export function caretAllowsHistory(target: HTMLTextAreaElement | null, input: string): boolean {
  if (!input) return true;
  if (!target) return false;
  const pos = typeof target.selectionStart === 'number' ? target.selectionStart : input.length;
  return !input.slice(0, pos).includes('\n');
}

function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++;
  }
  return i === needle.length;
}

/** 评分越低越靠前；<0 表示不匹配。前缀 > 子串 > 子序列 > 中文描述 > usage。 */
function commandScore(command: CommandInfo, query: string): number {
  if (!query) return 0;
  const name = (command?.name ?? '').toLowerCase();
  const desc = (command?.description ?? '').toLowerCase();
  const usage = (command?.usage ?? '').toLowerCase();
  if (name.startsWith(query)) return 0;
  if (name.includes(query)) return 10;
  if (isSubsequence(query, name)) return 20;
  if (desc.includes(query)) return 30;
  if (usage.includes(query)) return 35;
  return -1;
}

export function filterCommands(input: string, commands: CommandInfo[]): CommandInfo[] {
  if (typeof input !== 'string' || !input.startsWith('/') || !Array.isArray(commands)) return [];
  const query = input.slice(1).toLowerCase().trim();
  return commands
    .map((command, index) => ({ command, index, score: commandScore(command, query) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((item) => item.command);
}
