/**
 * server/routes/skills.ts —— Skills 管理（发现源/市场安装/GitHub 锁文件同步/用量台账）
 */
import type { Express, Request, Response } from 'express';
import { existsSync, readdirSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tenantIdOf, type RouteDeps } from './shared';
import { tenantSandboxPath } from '../tenant-workspace';
import { registerSkillImportRoute, registerSkillInstallRoutes } from './skills-manage';
import { registerSkillMarketRoutes } from './skills-market';
import { registerSkillSecurityRoutes } from './skill-security';
import { createInstallReviewHook } from '../skills-install-review';
import { readLockFile, installSkill, validateLockFile } from '../../kernel/skillsSync';
import { parseFrontMatter, fmString } from '../../kernel/frontmatter';
import type { SkillSource } from '../host/adapters/skills';

interface SkillsService {
  list: (workspace?: string) => {
    name: string;
    description: string;
    source: string;
    shadowed?: string[];
    bodyChars?: number;
    license?: string;
    allowedTools?: string[];
    metadata?: Record<string, string>;
    triggers?: string[];
    appliesWhen?: string[];
    rejectWhen?: string[];
    input?: string;
    output?: string;
    contractWarnings?: string[];
  }[];
  get: (n: string) => { ok: boolean; content?: string; error?: string };
  readBySource?: (source: SkillSource, name: string, workspace?: string) => string | null;
  usage?: () => Record<string, { indexShown: number; reads: number; bodyTokens: number; lastReadAt?: number }>;
  invalidateCache?: () => void;
}

async function handleSkillsSync(
  req: Request,
  res: Response,
  deps: RouteDeps,
  userSkillsDir: string,
  invalidate: () => void,
): Promise<void> {
  const { kernel } = deps;
  const only = Array.isArray(req.body?.names) ? req.body.names.map(String) : null;
  const force = !!req.body?.force;
  const { data, error } = readLockFile(kernel.rootDir);
  if (error) return void res.status(400).json({ error });
  if (!data) return void res.status(404).json({ error: '未找到 skills-lock.json' });
  const validation = validateLockFile(data);
  if (!validation.ok) {
    res.status(400).json({ error: `skills-lock 依赖图校验失败: ${validation.errors.join('；')}`, validation });
    return;
  }
  mkdirSync(userSkillsDir, { recursive: true });
  const reviewStaging = createInstallReviewHook({
    dataDir: kernel.paths.data,
    kernel,
    acknowledgeRisk: req.body?.acknowledgeRisk === true,
  });
  const results = [];
  for (const [name, entry] of Object.entries(data.skills)) {
    if (!only || only.includes(name)) results.push(await installSkill(name, entry, userSkillsDir, { force, reviewStaging }));
  }
  if (results.some((r) => r.installed)) {
    invalidate();
    try {
      await kernel.plugins.reload('skills');
    } catch {
      /* 重载失败：下次加载仍会看到新目录 */
    }
  }
  const reviewBlocked = results.find((r) => r.code === 'SKILL_SECURITY_BLOCKED' || r.code === 'SKILL_RISK_ACK_REQUIRED');
  if (reviewBlocked) {
    const status = reviewBlocked.code === 'SKILL_RISK_ACK_REQUIRED' ? 409 : 422;
    res.status(status).json({ ok: false, error: reviewBlocked.error, code: reviewBlocked.code, results, review: reviewBlocked.details });
    return;
  }
  res.json({ ok: results.every((r) => r.ok), results });
}

export function registerSkillRoutes(app: Express, deps: RouteDeps): void {
  const { kernel } = deps;
  const getSkillsService = (): SkillsService | undefined => kernel.plugins.resolveService('service:skills') as SkillsService | undefined;
  const marketDir = join(kernel.rootDir, 'market');
  const userSkillsDir = join(kernel.paths.data, 'skills');

  const descOf = (dir: string): string => {
    try {
      const fm = parseFrontMatter(readFileSync(join(dir, 'SKILL.md'), 'utf-8'));
      return fmString(fm.data, 'description') || '(无描述)';
    } catch {
      return '(无描述)';
    }
  };

  app.get('/api/skills', (req, res) => {
    const workspaceId = req.query.workspaceId;
    const project = typeof workspaceId === 'string' ? deps.store.listWorkspaces().find((entry) => entry.id === workspaceId) : undefined;
    if (workspaceId !== undefined && !project) return res.status(404).json({ error: '项目不存在' });
    // 团队租户的 Agent 在 <project>/.tenants/<tenant> 下工作；UI 必须看同一目录，否则项目技能列表与实际可见技能会分叉。
    const workspaceRoot = project ? tenantSandboxPath(project.path, tenantIdOf(req)) : undefined;
    const installed = getSkillsService()?.list(workspaceRoot) ?? [];
    const market: { name: string; description: string }[] = [];
    if (existsSync(marketDir)) {
      for (const e of readdirSync(marketDir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const skillDir = join(marketDir, e.name);
        if (!existsSync(join(skillDir, 'SKILL.md'))) continue;
        if (installed.some((s) => s.name === e.name)) continue;
        market.push({ name: e.name, description: descOf(skillDir) });
      }
    }
    res.json({ installed, market });
  });

  // skills-lock.json（GitHub 源 + 哈希锁）：可同步项与本地状态
  app.get('/api/skills/lock', (_req, res) => {
    const workspaceId = _req.query.workspaceId;
    const project = typeof workspaceId === 'string' ? deps.store.listWorkspaces().find((entry) => entry.id === workspaceId) : undefined;
    if (workspaceId !== undefined && !project) return res.status(404).json({ error: '项目不存在' });
    const { file, data, error } = readLockFile(kernel.rootDir);
    const validation = data ? validateLockFile(data) : undefined;
    const workspaceRoot = project ? tenantSandboxPath(project.path, tenantIdOf(_req)) : undefined;
    const installed = new Set((getSkillsService()?.list(workspaceRoot) ?? []).map((s) => s.name));
    const skills = Object.entries(data?.skills ?? {}).map(([name, e]) => ({
      name,
      source: e.source,
      sourceType: e.sourceType ?? 'github',
      skillPath: e.skillPath,
      version: e.version,
      requires: e.requires,
      computedHash: e.computedHash,
      installed: installed.has(name),
    }));
    res.json({ file, error, count: skills.length, skills, validation });
  });

  // 按锁文件安装（默认只装缺失项；force=true 覆盖并放行哈希不符）
  app.post('/api/skills/sync', (req, res) =>
    handleSkillsSync(req, res, deps, userSkillsDir, () => getSkillsService()?.invalidateCache?.()),
  );

  app.get('/api/skills/usage', (_req, res) => {
    res.json({ usage: getSkillsService()?.usage?.() ?? {} });
  });
  registerSkillSecurityRoutes(app, deps);
  registerSkillMarketRoutes(app, deps, { getSkillsService });

  app.get('/api/skills/:source/:name/read', (req, res) => {
    const source = String(req.params.source) as SkillSource;
    const name = String(req.params.name).replace(/[^\w\u4e00-\u9fa5-]/g, '');
    const workspaceId = req.query.workspaceId;
    const project = typeof workspaceId === 'string' ? deps.store.listWorkspaces().find((entry) => entry.id === workspaceId) : undefined;
    if (workspaceId !== undefined && !project) return res.status(404).json({ error: '项目不存在' });
    const workspaceRoot = project ? tenantSandboxPath(project.path, tenantIdOf(req)) : undefined;
    const svc = getSkillsService();
    const content = svc?.readBySource ? svc.readBySource(source, name, workspaceRoot) : null;
    if (content !== null) return res.json({ name, content });
    // 兜底：老式按来源目录直读（服务未提供 readBySource 时）
    const dir =
      source === 'builtin'
        ? join(kernel.rootDir, 'core', 'skills', 'builtin')
        : source === 'pack'
          ? join(kernel.rootDir, 'vendor')
          : userSkillsDir;
    const direct = join(dir, name, 'SKILL.md');
    if (existsSync(direct)) return res.json({ name, content: readFileSync(direct, 'utf-8') });
    if (source === 'pack') {
      for (const pack of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, pack.name, name, 'SKILL.md');
        if (existsSync(p)) return res.json({ name, content: readFileSync(p, 'utf-8') });
        const nested = join(dir, pack.name, 'skills', name, 'SKILL.md');
        if (existsSync(nested)) return res.json({ name, content: readFileSync(nested, 'utf-8') });
      }
    }
    res.status(404).json({ error: '技能不存在' });
  });

  registerSkillInstallRoutes(app, deps, { getSkillsService });
  registerSkillImportRoute(app, deps, { getSkillsService });
}
