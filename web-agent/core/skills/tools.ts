/**
 * core/skills/tools.ts —— 技能相关工具注册（list / get / get_file / backups / rollback）
 * 从 index.ts 拆出：工具 schema 与错误文案保持不变，路径防穿越与 grep 逻辑独立成纯函数。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import type { SkillInfo } from './index';
import type { SkillEntry } from './scan';
import type { UsageLedger } from './usage';

/** get_skill_file 单文件读取上限（字符） */
const FILE_CHAR_LIMIT = 200_000;

export interface SkillToolDeps {
  list: (workspace?: string) => SkillInfo[];
  get: (name: string, workspace?: string) => { ok: boolean; content?: string; error?: string };
  entryOf: (name: string, workspace?: string) => SkillEntry | undefined;
  ledger: UsageLedger;
  activeSkills: Map<string, { name: string; at: number }>;
  activeKey: (tenantId: string | undefined, sessionId: string | undefined) => string;
  userSkillsDir: string;
  clearScanCache: () => void;
  estimateTokens: (text: string) => number;
  adminToolDenied: (tctx: ToolContext, action: string) => string | null;
  listSkillBackups: (name: string, dir: string) => string[];
  rollbackSkill: (name: string, dir: string, backup?: string) => { ok: boolean; error?: string };
}

/** 把相对路径安全解析到 baseRoot 内；越界（绝对路径 / .. 穿越 / 盘符）返回 null */
function safeResolve(baseRoot: string, rel: string): string | null {
  if (!rel || rel.includes('\0')) return null;
  const resolved = resolve(baseRoot, rel);
  const normRoot = resolve(baseRoot);
  if (resolved !== normRoot && !resolved.startsWith(normRoot + sep)) return null;
  return resolved;
}

function grepText(content: string, pattern: string): { body: string; matches: number } | null {
  const lines = content.split('\n');
  const lower = pattern.toLowerCase();
  const hits: number[] = [];
  lines.forEach((ln, i) => {
    if (ln.toLowerCase().includes(lower)) hits.push(i);
  });
  if (hits.length === 0) return null;
  const around = new Set<number>();
  for (const h of hits.slice(0, 80)) for (let d = -2; d <= 2; d++) if (lines[h + d] !== undefined) around.add(h + d);
  const outLines: string[] = [];
  let prev = -2;
  for (const i of [...around].sort((a, b) => a - b)) {
    if (i !== prev + 1) outLines.push('…');
    outLines.push(`${i + 1}: ${lines[i]}`);
    prev = i;
  }
  return { body: outLines.join('\n'), matches: hits.length };
}

function availableFiles(entry: SkillEntry, rel: string): string[] {
  const listAt = (base: string): string[] => {
    const resolved = safeResolve(base, rel);
    if (!resolved) return [];
    const dir = dirname(resolved);
    const normBase = resolve(base);
    if (!dir.startsWith(normBase) || !existsSync(dir) || !statSync(dir).isDirectory()) return [];
    try {
      return readdirSync(dir, { withFileTypes: true })
        .map((e) => e.name)
        .slice(0, 40);
    } catch {
      return [];
    }
  };
  return [...new Set([...listAt(entry.dir), ...(entry.packRoot ? listAt(entry.packRoot) : [])])];
}

function readSkillFile(entry: SkillEntry, rel: string, pattern: string) {
  const candidates = [safeResolve(entry.dir, rel)];
  if (entry.packRoot) candidates.push(safeResolve(entry.packRoot, rel));
  for (const p of candidates) {
    if (!p || !existsSync(p) || !statSync(p).isFile()) continue;
    const content = readFileSync(p, 'utf-8');
    if (!pattern) {
      const truncated = content.length > FILE_CHAR_LIMIT;
      return { ok: true, data: { path: rel, truncated, content: truncated ? content.slice(0, FILE_CHAR_LIMIT) : content } };
    }
    const hit = grepText(content, pattern);
    if (!hit) return { ok: true, data: { path: rel, grep: pattern, matches: 0, content: `（无匹配行: ${pattern}）` } };
    return {
      ok: true,
      data: {
        path: rel,
        grep: pattern,
        matches: hit.matches,
        truncated: hit.body.length > FILE_CHAR_LIMIT,
        content: hit.body.length > FILE_CHAR_LIMIT ? hit.body.slice(0, FILE_CHAR_LIMIT) : hit.body,
      },
    };
  }
  const avail = availableFiles(entry, rel);
  return {
    ok: false,
    error: `文件不存在: ${rel}（技能内路径相对技能根；shared/ scripts/ docs/ .claude/ 相对技能包根，已自动尝试两者）${avail.length ? `。可用文件: ${avail.join('、')}` : ''}`,
  };
}

function registerListTool(ctx: PluginContext, deps: SkillToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'list_skills',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      output: '{count, skills: [{name, description, source, shadowed?, allowedTools?, bodyChars?}]}',
      outputSchema: {
        type: 'object',
        required: ['count', 'skills'],
        properties: { count: { type: 'integer' }, skills: { type: 'array' } },
      },
      description:
        '列出全部可用技能（项目级 / 已安装 / 技能包 / 内置）：名称、描述、来源。同名技能按 project>user>pack>builtin 生效，被覆盖者标 shadowed。',
      parameters: { type: 'object', properties: {} },
      async handler(_args: unknown, tctx: ToolContext) {
        const skills = deps.list(tctx.sandboxRoot);
        return { ok: true, data: { count: skills.length, skills } };
      },
    },
  });
}

function registerGetTool(ctx: PluginContext, deps: SkillToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'get_skill',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      output: '{name, source, version?, requires?, allowedTools?, content}；content 为 SKILL.md 全文',
      outputSchema: {
        type: 'object',
        required: ['name', 'content'],
        properties: {
          name: { type: 'string' },
          source: { type: 'string' },
          content: { type: 'string' },
          version: { type: 'string' },
          allowedTools: { type: 'array' },
        },
      },
      description:
        '读取指定技能全文（SKILL.md，含 frontmatter 与正文）。任务与某技能相关时先读它再执行；正文较长时优先看其中的流程与清单。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '技能名称（list_skills 可查）' } },
        required: ['name'],
      },
      async handler(args: { name?: string }, tctx: ToolContext) {
        const r = deps.get(String(args.name ?? ''), tctx.sandboxRoot);
        if (!r.ok) return { ok: false, error: r.error };
        const e = deps.entryOf(String(args.name ?? ''), tctx.sandboxRoot);
        const canonical = e?.name ?? String(args.name ?? '');
        const row = deps.ledger.row(canonical);
        row.reads++;
        row.bodyTokens += deps.estimateTokens(r.content ?? '');
        row.lastReadAt = Date.now();
        deps.ledger.markDirty();
        deps.activeSkills.set(deps.activeKey(tctx.tenantId, tctx.sessionId), { name: canonical, at: Date.now() });
        return {
          ok: true,
          data: {
            name: e?.name ?? args.name,
            source: e?.source,
            version: e?.version,
            requires: e?.requires,
            allowedTools: e?.allowedTools,
            content: r.content,
          },
        };
      },
    },
  });
}

function registerGetFileTool(ctx: PluginContext, deps: SkillToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'get_skill_file',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      limits: `仅限技能目录/技能包根内；单文件 ${FILE_CHAR_LIMIT} 字符上限`,
      output: '{skill, path, content, truncated, matches?}',
      outputSchema: {
        type: 'object',
        required: ['skill', 'path', 'content'],
        properties: {
          skill: { type: 'string' },
          path: { type: 'string' },
          content: { type: 'string' },
          truncated: { type: 'boolean' },
          matches: { type: 'integer' },
        },
      },
      description:
        '读取技能内资源文件的文本内容（仅限技能目录/技能包根内，路径防穿越）。多文件技能包的 SKILL.md 会引用 agents/<name>_agent.md（子代理定义）、references/（规范）、templates/（模板）、shared/（跨技能协议）、scripts/（校验脚本）。大文档先用 grep 参数定位章节再读，避免整文塞满上下文。',
      parameters: {
        type: 'object',
        properties: {
          skill: { type: 'string', description: '技能名称（list_skills 可查）' },
          path: { type: 'string', description: '技能内相对路径；shared/ scripts/ docs/ .claude/ 这类跨技能路径相对技能包根，自动解析' },
          grep: { type: 'string', description: '可选：只在文件内搜索匹配行（大小写不敏感），返回匹配行+行号+各 2 行上下文' },
        },
        required: ['skill', 'path'],
      },
      async handler(args: { skill?: string; path?: string; grep?: string }, tctx: ToolContext) {
        const entry = deps.entryOf(String(args.skill ?? ''), tctx.sandboxRoot);
        if (!entry) return { ok: false, error: `技能不存在: ${args.skill}（用 list_skills 查看）` };
        deps.activeSkills.set(deps.activeKey(tctx.tenantId, tctx.sessionId), { name: entry.name, at: Date.now() });
        const result = readSkillFile(entry, String(args.path ?? ''), String(args.grep ?? '').trim());
        if (!result.ok) return { ok: false, error: result.error };
        return { ok: true, data: { skill: args.skill, ...result.data } };
      },
    },
  });
}

function registerBackupsTool(ctx: PluginContext, deps: SkillToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'list_skill_backups',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      output: '{name, count, backups}',
      outputSchema: {
        type: 'object',
        required: ['name', 'count', 'backups'],
        properties: { name: { type: 'string' }, count: { type: 'integer' }, backups: { type: 'array' } },
      },
      description: '列出某个已安装技能保留的历史版本备份（覆盖安装前自动生成，最多 5 份）。',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      async handler(args: { name?: string }) {
        const name = String(args.name ?? '').trim();
        if (!name) return { ok: false, error: '缺少 name' };
        const backups = deps.listSkillBackups(name, deps.userSkillsDir);
        return { ok: true, data: { name, count: backups.length, backups } };
      },
    },
  });
}

function registerRollbackTool(ctx: PluginContext, deps: SkillToolDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'rollback_skill',
      risk: 'medium',
      costHint: 'low',
      sideEffect: 'write',
      approval: true,
      output: '{name, installed, files, backup}',
      outputSchema: {
        type: 'object',
        required: ['name', 'installed', 'files', 'backup'],
        properties: { name: { type: 'string' }, installed: { type: 'boolean' }, files: { type: 'integer' }, backup: { type: 'string' } },
      },
      description: '把已安装技能回滚到最近一次（或指定）备份；回滚走原子换入，失败时当前版本保持不变。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '技能名称' },
          backup: { type: 'string', description: '可选：list_skill_backups 返回的备份目录；省略则用最近一份' },
        },
        required: ['name'],
      },
      async handler(args: { name?: string; backup?: string }, tctx: ToolContext) {
        const denied = deps.adminToolDenied(tctx, '回滚全局技能');
        if (denied) return { ok: false, error: denied };
        const name = String(args.name ?? '').trim();
        if (!name) return { ok: false, error: '缺少 name' };
        const result = deps.rollbackSkill(name, deps.userSkillsDir, args.backup ? String(args.backup) : undefined);
        if (!result.ok) return { ok: false, error: result.error ?? '回滚失败' };
        deps.clearScanCache();
        return { ok: true, data: result };
      },
    },
  });
}

export function registerSkillTools(ctx: PluginContext, deps: SkillToolDeps): void {
  registerListTool(ctx, deps);
  registerGetTool(ctx, deps);
  registerGetFileTool(ctx, deps);
  registerBackupsTool(ctx, deps);
  registerRollbackTool(ctx, deps);
}
