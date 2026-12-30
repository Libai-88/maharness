/**
 * server/claude-import/sources.ts —— 只读扫描工作区 .claude 资产（agents/commands/hooks），绝不执行任何外部命令
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fmList, fmString, parseFrontMatter } from '../../kernel/frontmatter';
import { safeImportSlug } from './template';

export type SyncState = 'added' | 'unchanged' | 'changed';

export interface ClaudeAgentSource {
  slug: string;
  name: string;
  description: string;
  tools: string[];
  model: string;
  body: string;
  sourceRel: string;
  sha256: string;
  syncState: SyncState;
}

export interface ClaudeCommandSource {
  slug: string;
  name: string;
  description: string;
  argumentHint: string;
  template: string;
  sourceRel: string;
  sha256: string;
  syncState: SyncState;
}

export interface ClaudeHookSource {
  id: string;
  event: string;
  matcher: string;
  command: string;
  sha256: string;
  externalShell: true;
  autoExecute: false;
  approved: boolean;
}

export interface ClaudeScanResult {
  workspace: string;
  agents: ClaudeAgentSource[];
  commands: ClaudeCommandSource[];
  hooks: ClaudeHookSource[];
  settingsWarnings: string[];
}

export function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function normalizeText(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

function syncStateOf(known: Record<string, string>, rel: string, sha256: string): SyncState {
  const prev = known[rel];
  if (!prev) return 'added';
  return prev === sha256 ? 'unchanged' : 'changed';
}

function readMarkdownFiles(dir: string): { rel: string; text: string }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md') && !e.name.includes('..'))
    .map((e) => ({ rel: e.name, text: normalizeText(readFileSync(join(dir, e.name), 'utf8')) }));
}

function scanAgents(workspace: string, known: Record<string, string>): ClaudeAgentSource[] {
  const files = readMarkdownFiles(join(workspace, '.claude', 'agents'));
  return files.map(({ rel, text }) => {
    const { data, body } = parseFrontMatter(text);
    const sha256 = sha256Of(text);
    const name = fmString(data, 'name') || basename(rel, '.md');
    return {
      slug: safeImportSlug(name, basename(rel, '.md')),
      name: name.slice(0, 120),
      description: fmString(data, 'description').slice(0, 500),
      tools: fmList(data, 'tools'),
      model: fmString(data, 'model'),
      body: body.trim(),
      sourceRel: `.claude/agents/${rel}`,
      sha256,
      syncState: syncStateOf(known, `.claude/agents/${rel}`, sha256),
    };
  });
}

function scanCommands(workspace: string, known: Record<string, string>): ClaudeCommandSource[] {
  const files = readMarkdownFiles(join(workspace, '.claude', 'commands'));
  return files.map(({ rel, text }) => {
    const { data, body } = parseFrontMatter(text);
    const sha256 = sha256Of(text);
    const rawName = fmString(data, 'name') || basename(rel, '.md');
    return {
      slug: safeImportSlug(rawName, basename(rel, '.md')),
      name: rawName,
      description: fmString(data, 'description').slice(0, 500),
      argumentHint: fmString(data, 'argument-hint'),
      template: body.trim(),
      sourceRel: `.claude/commands/${rel}`,
      sha256,
      syncState: syncStateOf(known, `.claude/commands/${rel}`, sha256),
    };
  });
}

interface RawHookEntry {
  type?: unknown;
  command?: unknown;
}

interface RawHookGroup {
  matcher?: unknown;
  hooks?: unknown;
}

function flattenHooks(raw: unknown, approvedHashes: Set<string>): ClaudeHookSource[] {
  if (!raw || typeof raw !== 'object') return [];
  const out: ClaudeHookSource[] = [];
  for (const [event, groups] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups as RawHookGroup[]) {
      if (!group || !Array.isArray(group.hooks)) continue;
      const matcher = typeof group.matcher === 'string' ? group.matcher : '';
      for (const h of group.hooks as RawHookEntry[]) {
        if (!h || typeof h.command !== 'string' || !h.command.trim()) continue;
        const sha256 = sha256Of(h.command);
        out.push({
          id: `${event}:${sha256.slice(0, 16)}`,
          event,
          matcher,
          command: h.command,
          sha256,
          externalShell: true,
          autoExecute: false,
          approved: approvedHashes.has(sha256),
        });
      }
    }
  }
  return out;
}

function scanSettings(workspace: string, approvedHashes: Set<string>): { hooks: ClaudeHookSource[]; warnings: string[] } {
  const file = join(workspace, '.claude', 'settings.json');
  if (!existsSync(file)) return { hooks: [], warnings: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { hooks?: unknown };
    return { hooks: flattenHooks(parsed.hooks, approvedHashes), warnings: [] };
  } catch (err) {
    return { hooks: [], warnings: [`settings.json 解析失败：${err instanceof Error ? err.message : String(err)}`] };
  }
}

/** 只读扫描入口：knownHashes 来自已导入 manifest（sourceRel → sha256），approvedHashes 为已显式批准 hook 命令哈希。 */
export function scanClaudeWorkspace(
  workspace: string,
  knownHashes: Record<string, string> = {},
  approvedHashes: ReadonlySet<string> = new Set(),
): ClaudeScanResult {
  const settings = scanSettings(workspace, new Set(approvedHashes));
  return {
    workspace,
    agents: scanAgents(workspace, knownHashes),
    commands: scanCommands(workspace, knownHashes),
    hooks: settings.hooks,
    settingsWarnings: settings.warnings,
  };
}
