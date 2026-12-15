/**
 * core/skills/index.ts —— 技能系统插件（兼容开源 skills 生态 + 按需路由 + 用量台账）
 * 发现源与优先级（同名时高者胜出，胜出记录 shadowed 供 UI 提示）：
 *   project  <工作区>/.maharness/skills、.claude/skills、.agents/skills
 *   user     data/skills（web 端安装 / 自进化采纳）
 *   pack     vendor/<包>/{skills/}?<技能名>/SKILL.md（开源技能包，如 ARS、emilkowalski/skills）
 *   builtin  core/skills/builtin（随产品分发）
 * 注入策略（关键）：正文永不注入；每轮只注入「技能索引」（name + 截断描述），
 *   且默认按当前任务相关性取 top-K（skills.enabled=routing），受 indexMaxTokens 预算约束；
 *   全文仍由 get_skill 懒加载，读取量记入 data/skill-usage.json 台账。
 * frontmatter 走 kernel/frontmatter 真解析（name/description/license/allowed-tools/metadata/契约字段）。
 *
 * 本文件只负责入口装配与 frontmatter → SkillEntry；扫描/路由/台账/钩子/工具分别在
 * scan.ts / router.ts / usage.ts / indexer.ts / hooks.ts / tools.ts。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin, PluginContext } from '../../kernel/plugin-api';
import { fmList, fmMap, fmString, parseFrontMatter } from '../../kernel/core-sdk/content';
import { estimateTokens } from '../../kernel/core-sdk/model';
import { adminToolDenied, listSkillBackups, rollbackSkill } from '../../kernel/core-sdk/tools';
import { registerSkillHooks } from './hooks';
import { createSkillIndexer, type SkillEmbedding } from './indexer';
import { createSkillScanner, type SkillEntry, type SkillSource } from './scan';
import { createSkillService, registerSkillService } from './service';
import { registerSkillTools } from './tools';
import { createUsageLedger } from './usage';

export type { SkillSource } from './scan';

function textOr(value: string, fallback: string): string;
function textOr(value: string): string | undefined;
function textOr(value: string, fallback?: string) {
  return value || fallback;
}

function listOr(values: string[]) {
  return values.length ? values : undefined;
}

function metaOr(meta: Record<string, string>) {
  return Object.keys(meta).length ? meta : undefined;
}

function listOf(fm: ReturnType<typeof parseFrontMatter>, primary: string, fallback: string) {
  return listOr(fmList(fm.data, primary).length ? fmList(fm.data, primary) : fmList(fm.data, fallback));
}

function entryLists(fm: ReturnType<typeof parseFrontMatter>) {
  return {
    allowed: listOf(fm, 'allowed-tools', 'allowed_tools'),
    requires: listOr(fmList(fm.data, 'requires')),
    triggers: listOr(fmList(fm.data, 'triggers')),
    appliesWhen: listOf(fm, 'applies-when', 'applies_when'),
    rejectWhen: listOf(fm, 'reject-when', 'reject_when'),
    input: textOr(fmString(fm.data, 'input')),
    output: textOr(fmString(fm.data, 'output')),
    meta: fmMap(fm.data, 'metadata'),
  };
}

function contractWarningsOf(lists: ReturnType<typeof entryLists>): string[] {
  const checks: [boolean, string][] = [
    [!!lists.triggers, '缺少 triggers（至少一个触发场景）'],
    [!!lists.appliesWhen, '缺少 applies-when（至少一个适用条件）'],
    [!!lists.rejectWhen, '缺少 reject-when（至少一个拒绝条件）'],
    [!!lists.input, '缺少 input（输入契约）'],
    [!!lists.output, '缺少 output（输出契约）'],
  ];
  return checks.filter(([ok]) => !ok).map(([, message]) => message);
}

function readFrontMatter(dir: string): ReturnType<typeof parseFrontMatter> | null {
  const mdPath = join(dir, 'SKILL.md');
  if (!existsSync(mdPath)) return null;
  try {
    return parseFrontMatter(readFileSync(mdPath, 'utf-8'));
  } catch {
    return null;
  }
}

/** 单个技能目录 → SkillEntry；扫描器只负责找目录，frontmatter 解析留在本文件。 */
export function readEntry(dir: string, name: string, source: SkillSource, packRoot?: string): SkillEntry | null {
  const fm = readFrontMatter(dir);
  if (!fm) return null;
  const lists = entryLists(fm);
  const contractWarnings = contractWarningsOf(lists);
  return {
    name: textOr(fmString(fm.data, 'name'), name),
    description: textOr(fmString(fm.data, 'description'), '(无描述)'),
    source,
    packRoot,
    dir,
    license: textOr(fmString(fm.data, 'license')),
    version: textOr(fmString(fm.data, 'version')),
    requires: lists.requires,
    allowedTools: lists.allowed,
    metadata: metaOr(lists.meta),
    triggers: lists.triggers,
    appliesWhen: lists.appliesWhen,
    rejectWhen: lists.rejectWhen,
    input: lists.input,
    output: lists.output,
    contractWarnings: listOr(contractWarnings),
    bodyChars: fm.body.length,
  };
}

const rootDir = fileURLToPath(new URL('../..', import.meta.url));
const builtinDir = join(rootDir, 'core', 'skills', 'builtin');
const vendorDir = join(rootDir, 'vendor');

/** 索引扫描缓存有效期（毫秒）：避免每轮都重扫目录 */
const SCAN_TTL = 5_000;
/** 项目级技能目录候选（兼容 Claude Code / Codex 生态） */
const PROJECT_DIRS = ['.maharness/skills', '.claude/skills', '.agents/skills'];
const activeKey = (tenantId?: string, sessionId?: string): string => `${tenantId ?? 'default'}\u0000${sessionId ?? '_default'}`;

function readOptions(ctx: PluginContext) {
  const mode = ctx.config.get<string>('skills.enabled', 'routing');
  const topK = Math.max(1, ctx.config.get<number>('skills.topK', 8));
  const indexMaxTokens = Math.max(100, ctx.config.get<number>('skills.indexMaxTokens', 900));
  const descMaxChars = Math.max(40, ctx.config.get<number>('skills.descMaxChars', 160));
  const vendor = ctx.config.get<string>('skills.vendorDir', ctx.paths.root ? join(ctx.paths.root, 'vendor') : vendorDir);
  return { mode, topK, indexMaxTokens, descMaxChars, skillVendorDir: resolve(vendor) };
}

function logReady(ctx: PluginContext, all: SkillInfo[], mode: string): void {
  const count = (source: SkillSource) => all.filter((s) => s.source === source).length;
  ctx.logger.info(
    `技能就绪: ${all.length} 个（内置 ${count('builtin')} / 包 ${count('pack')} / 已装 ${count('user')} / 项目 ${count('project')}），索引模式=${mode}`,
  );
}

let flushNow: (() => void) | null = null;
let stopTimer: (() => void) | null = null;

export interface SkillInfo {
  name: string;
  description: string;
  source: SkillSource;
  /** 同名技能被更高优先级覆盖时列出 */
  shadowed?: SkillSource[];
  license?: string;
  version?: string;
  requires?: string[];
  allowedTools?: string[];
  metadata?: Record<string, string>;
  /** 触发技能候选的用户意图关键词或短语 */
  triggers?: string[];
  /** 适用条件，供路由与 UI 展示 */
  appliesWhen?: string[];
  /** 明确拒绝条件，避免将技能套用到不适合的任务 */
  rejectWhen?: string[];
  /** 技能输入契约（自然语言或 schema 摘要） */
  input?: string;
  /** 技能输出契约（自然语言或 schema 摘要） */
  output?: string;
  /** 契约 schema 校验告警；保留技能可发现性，不因旧技能缺字段而丢失 */
  contractWarnings?: string[];
  /** 正文字符数（索引预算与台账用） */
  bodyChars?: number;
}

function createRuntime(ctx: PluginContext) {
  const opts = readOptions(ctx);
  const userSkillsDir = join(ctx.paths.data, 'skills');
  const ledger = createUsageLedger(ctx.paths.data, join(ctx.paths.data, 'skill-usage.json'));
  const { scan, clear } = createSkillScanner({
    userSkillsDir,
    vendorDir: opts.skillVendorDir,
    builtinDir,
    projectDirs: PROJECT_DIRS,
    defaultRoot: () => ctx.config.get<string>('sandboxRoot', rootDir),
    ttl: SCAN_TTL,
    readEntry,
  });
  const service = createSkillService(scan);
  let embedding: SkillEmbedding | undefined;
  ctx.inject?.('service:embedding', (value) => {
    embedding = value as typeof embedding;
  });
  const indexer = createSkillIndexer({
    scan,
    ledger,
    mode: opts.mode,
    topK: opts.topK,
    indexMaxTokens: opts.indexMaxTokens,
    descMaxChars: opts.descMaxChars,
    embedding: () => embedding,
    estimateTokens,
  });
  return { ...opts, userSkillsDir, ledger, clear, service, indexer, embedding: () => embedding };
}

type SkillRuntime = ReturnType<typeof createRuntime>;

function wireSkills(ctx: PluginContext, rt: SkillRuntime): void {
  const activeSkills = new Map<string, { name: string; at: number }>();
  registerSkillHooks(ctx, {
    embedding: rt.embedding,
    indexer: rt.indexer,
    entryOf: rt.service.entryOf,
    activeSkills,
    activeKey,
    maxTokens: rt.indexMaxTokens,
  });
  registerSkillTools(ctx, {
    list: rt.service.list,
    get: rt.service.get,
    entryOf: rt.service.entryOf,
    ledger: rt.ledger,
    activeSkills,
    activeKey,
    userSkillsDir: rt.userSkillsDir,
    clearScanCache: rt.clear,
    estimateTokens,
    adminToolDenied,
    listSkillBackups,
    rollbackSkill,
  });
  registerSkillService(ctx, rt.service, {
    packDir: rt.skillVendorDir,
    ledger: rt.ledger,
    invalidate: () => {
      rt.clear();
      rt.indexer.reset();
    },
  });
}

export default {
  id: 'skills',
  name: '技能系统',
  version: '0.3.0',
  onLoad(ctx) {
    const rt = createRuntime(ctx);
    wireSkills(ctx, rt);
    flushNow = rt.ledger.flush;
    stopTimer = rt.ledger.stop;
    logReady(ctx, rt.service.list(), rt.mode);
  },
  onStop() {
    flushNow?.();
    stopTimer?.();
    flushNow = null;
    stopTimer = null;
  },
} satisfies Plugin;
