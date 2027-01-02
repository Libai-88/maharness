/**
 * core/skills/service.ts —— 技能服务（列表 / 取原文 / 名称解析 / 服务注册）
 * 从 index.ts 拆出：只依赖扫描结果，不碰钩子与工具注册。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginContext } from '../../kernel/plugin-api';
import type { SkillInfo } from './index';
import type { SkillEntry, SkillScanResult, SkillSource } from './scan';
import type { UsageLedger } from './usage';

const PRECEDENCE: SkillSource[] = ['project', 'user', 'pack', 'builtin'];

/** 技能名归一化：忽略大小写、空白与分隔符差异（academic_paper / Academic Paper → academic-paper）。 */
export function normalizeSkillKey(name: string): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_./\\]+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fa5-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function publicInfo(e: SkillEntry, shadows: SkillSource[]): SkillInfo {
  const info: SkillInfo = { name: e.name, description: e.description, source: e.source };
  if (shadows.length) info.shadowed = shadows;
  if (e.license) info.license = e.license;
  if (e.version) info.version = e.version;
  if (e.requires?.length) info.requires = e.requires;
  if (e.allowedTools?.length) info.allowedTools = e.allowedTools;
  if (e.metadata) info.metadata = e.metadata;
  if (e.triggers) info.triggers = e.triggers;
  if (e.appliesWhen) info.appliesWhen = e.appliesWhen;
  if (e.rejectWhen) info.rejectWhen = e.rejectWhen;
  if (e.input) info.input = e.input;
  if (e.output) info.output = e.output;
  if (e.contractWarnings) info.contractWarnings = e.contractWarnings;
  if (e.bodyChars) info.bodyChars = e.bodyChars;
  return info;
}

export interface SkillService {
  list: (workspace?: string) => SkillInfo[];
  get: (name: string, workspace?: string) => { ok: boolean; content?: string; error?: string };
  entryOf: (name: string, workspace?: string) => SkillEntry | undefined;
  readBySource: (source: SkillSource, name: string, workspace?: string) => string | null;
}

function resolveSkillEntry(index: SkillScanResult['index'], name: string): SkillEntry | undefined {
  const raw = String(name ?? '').trim();
  if (!raw) return undefined;
  const direct = index.get(raw) ?? index.get(raw.replace(/[^\w.\u4e00-\u9fa5-]/g, ''));
  if (direct) return direct.entry;
  // 非原生模型常把技能名写成大小写/空格/下划线变体；归一化后再做唯一前缀匹配。
  const key = normalizeSkillKey(raw);
  if (!key) return undefined;
  const normalized = new Map<string, SkillEntry>();
  for (const [skillName, value] of index) normalized.set(normalizeSkillKey(skillName), value.entry);
  const exact = normalized.get(key);
  if (exact) return exact;
  const prefixed = [...normalized.entries()].filter(([candidate]) => candidate.startsWith(key));
  return prefixed.length === 1 ? prefixed[0][1] : undefined;
}

function skillSuggestion(index: SkillScanResult['index'], name: string): string {
  const key = normalizeSkillKey(name);
  if (!key) return '';
  const hits = [...index.keys()].filter(
    (candidate) => normalizeSkillKey(candidate).includes(key) || key.includes(normalizeSkillKey(candidate)),
  );
  return hits.length ? `；你是不是想用: ${hits.slice(0, 5).join('、')}` : '';
}

export function createSkillService(scan: (workspace?: string) => SkillScanResult): SkillService {
  const list = (workspace?: string): SkillInfo[] => {
    const { index } = scan(workspace);
    const available = new Set(index.keys());
    return [...index.values()]
      .map((v) => {
        const info = publicInfo(v.entry, v.shadows);
        const missing = (v.entry.requires ?? []).filter((name) => !available.has(name));
        if (missing.length) {
          info.contractWarnings = [...(info.contractWarnings ?? []), `缺少依赖技能: ${missing.join(', ')}`];
        }
        return info;
      })
      .sort((a, b) => PRECEDENCE.indexOf(a.source) - PRECEDENCE.indexOf(b.source) || a.name.localeCompare(b.name));
  };

  const entryOf = (name: string, workspace?: string): SkillEntry | undefined => resolveSkillEntry(scan(workspace).index, name);

  const get = (name: string, workspace?: string): { ok: boolean; content?: string; error?: string } => {
    const e = entryOf(name, workspace);
    if (!e) {
      const hint = skillSuggestion(scan(workspace).index, name);
      return { ok: false, error: `技能不存在: ${name}（用 list_skills 查看可用技能${hint}）` };
    }
    try {
      return { ok: true, content: readFileSync(join(e.dir, 'SKILL.md'), 'utf-8') };
    } catch (err) {
      return { ok: false, error: `读取失败: ${err instanceof Error ? err.message : String(err)}` };
    }
  };

  const readBySource = (source: SkillSource, name: string, workspace?: string): string | null => {
    const e = entryOf(name, workspace);
    if (!e || e.source !== source) return null;
    try {
      return readFileSync(join(e.dir, 'SKILL.md'), 'utf-8');
    } catch {
      return null;
    }
  };

  return { list, get, entryOf, readBySource };
}

export interface SkillServiceRegistration {
  packDir: string;
  ledger: UsageLedger;
  invalidate: () => void;
}

export function registerSkillService(ctx: PluginContext, service: SkillService, opts: SkillServiceRegistration): void {
  ctx.register({
    kind: 'service',
    service: {
      id: 'skills',
      instance: {
        list: service.list,
        get: service.get,
        entryOf: service.entryOf,
        packDir: opts.packDir,
        /** 供 UI/管理端按来源+名称读原文（project/user/pack/builtin 由服务定位目录） */
        readBySource: service.readBySource,
        usage: opts.ledger.all,
        invalidateCache: opts.invalidate,
      },
    },
  });
}
