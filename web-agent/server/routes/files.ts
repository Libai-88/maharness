/**
 * server/routes/files.ts —— 文件 API（沙箱内）
 * 沙箱安全工具从 kernel/sandbox 导入（基础设施层，非插件耦合）。
 * isProtectedWritePath / isDeniedReadPath 契约：.env / data/ 读拒；
 * kernel/、core/chat/ 写拒；AGENT_ALLOW_CORE_EDIT=1 放行。
 */
import type { Express, Request, Response } from 'express';
import { statSync, readdirSync, existsSync, writeFileSync, mkdirSync, type Dirent } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import { resolveInSandbox, readTextSmart, isProtectedWritePath, isDeniedReadPath } from '../../kernel/sandbox';
import { openInExplorer, requestWorkspace, tenantIdOf, type RouteDeps } from './shared';
import { assertTenantStorage, invalidateTenantStorage, TenantStorageQuotaError } from '../tenant-quota';

type FileCtx = { deps: RouteDeps; kernel: RouteDeps['kernel']; sandboxOf: (req: Request) => string };

/** 文件树（单层，前端懒加载展开；忽略噪音目录） */
const TREE_IGNORE = new Set(['node_modules', '.git', 'dist', 'data', '.dsh', '.idea', '__pycache__', 'coverage']);

type FileEntry = { name: string; type: 'dir' | 'file'; size?: number; mtime?: number };

function listDirEntries(dir: string, includeMtime: boolean): FileEntry[] {
  return readdirSync(dir, { withFileTypes: true })
    .map((e) => {
      const full = resolve(dir, e.name);
      try {
        const s = statSync(full);
        return {
          name: e.name,
          type: e.isDirectory() ? ('dir' as const) : ('file' as const),
          size: s.size,
          ...(includeMtime ? { mtime: s.mtimeMs } : {}),
        };
      } catch {
        return { name: e.name, type: e.isDirectory() ? ('dir' as const) : ('file' as const) };
      }
    })
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

function handleTree(ctx: FileCtx, req: Request, res: Response): void {
  try {
    const sandbox = ctx.sandboxOf(req);
    const dir = resolveInSandbox(sandbox, String(req.query.path ?? '.'));
    if (!existsSync(dir)) {
      res.status(404).json({ error: '目录不存在' });
      return;
    }
    const entries = listDirEntries(dir, false).filter((e) => !TREE_IGNORE.has(e.name) && !e.name.startsWith('.'));
    res.json({ path: relative(sandbox, dir) || '.', entries });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
}

function handleListFiles(ctx: FileCtx, req: Request, res: Response): void {
  try {
    const sandbox = ctx.sandboxOf(req);
    const dir = resolveInSandbox(sandbox, String(req.query.path ?? '.'));
    if (!existsSync(dir)) {
      res.status(404).json({ error: '目录不存在' });
      return;
    }
    res.json({ path: relative(sandbox, dir) || '.', entries: listDirEntries(dir, true) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
}

function handleReadFile(ctx: FileCtx, req: Request, res: Response): void {
  try {
    const sandbox = ctx.sandboxOf(req);
    const file = resolveInSandbox(sandbox, String(req.query.path ?? ''));
    // C-S4/H10 + A2：与 Agent 工具同一读边界，且按「沙箱根 ∪ 项目根」双基座判定
    if (isDeniedReadPath(file, sandbox, ctx.kernel.rootDir)) {
      res.status(403).json({ error: '拒绝读取受保护路径（.env / data/ 等敏感位置）' });
      return;
    }
    if (!existsSync(file)) {
      res.status(404).json({ error: '文件不存在' });
      return;
    }
    const r = readTextSmart(file);
    if (r.isBinary) {
      res.status(400).json({ error: '二进制文件不支持读取' });
      return;
    }
    res.json({ path: relative(sandbox, file), text: r.text, encoding: r.encoding });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
}

function handleWriteFile(ctx: FileCtx, req: Request, res: Response): void {
  try {
    const { path, content } = req.body ?? {};
    if (!path || content === undefined) {
      res.status(400).json({ error: '需要 path 与 content' });
      return;
    }
    const sandbox = ctx.sandboxOf(req);
    const file = resolveInSandbox(sandbox, String(path));
    // C-S4/H10：与 Agent 工具同一写边界（kernel/、core/chat/ 核心代码写拒；AGENT_ALLOW_CORE_EDIT=1 放行）
    if (isProtectedWritePath(file, sandbox, ctx.kernel.rootDir)) {
      res.status(403).json({ error: '拒绝写入受保护路径（kernel/ 与 core/chat/ 核心代码；如确需修改请设置 AGENT_ALLOW_CORE_EDIT=1）' });
      return;
    }
    const tenantId = tenantIdOf(req);
    const contentText = String(content);
    const existingBytes = existsSync(file) ? statSync(file).size : 0;
    const nextBytes = Buffer.byteLength(contentText, 'utf8');
    assertTenantStorage({
      base: ctx.kernel.config.get<string>('sandboxRoot', ctx.kernel.rootDir),
      tenantId,
      limitBytes: ctx.deps.store.getTenant(tenantId)?.maxStorageBytes ?? 0,
      additionalBytes: Math.max(0, nextBytes - existingBytes),
    });
    mkdirSync(resolve(file, '..'), { recursive: true });
    writeFileSync(file, contentText, 'utf8');
    invalidateTenantStorage(tenantId);
    res.json({ ok: true, path: relative(sandbox, file) });
  } catch (err) {
    if (err instanceof TenantStorageQuotaError) {
      res.status(413).json({ error: err.message, code: err.code });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
}

function walkFileSearch(dir: string, rel: string, q: string, results: { path: string; size: number }[]): void {
  if (results.length >= 200) return;
  const skip = new Set(['node_modules', '.git', 'dist', '.dsh', 'data']);
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (results.length >= 200) return;
    if (skip.has(e.name)) continue;
    const child = join(dir, e.name);
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      walkFileSearch(child, childRel, q, results);
      continue;
    }
    if (!e.name.toLowerCase().includes(q)) continue;
    let size = 0;
    try {
      size = statSync(child).size;
    } catch {
      /* 忽略 */
    }
    results.push({ path: childRel, size });
  }
}

function handleSearchFiles(ctx: FileCtx, req: Request, res: Response): void {
  try {
    const q = String(req.query.q ?? '')
      .trim()
      .toLowerCase();
    if (!q) {
      res.json({ query: '', results: [] });
      return;
    }
    const results: { path: string; size: number }[] = [];
    walkFileSearch(ctx.sandboxOf(req), '', q, results);
    res.json({ query: q, results });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
}

function handleOpenFile(ctx: FileCtx, req: Request, res: Response): void {
  try {
    const relPath = String(req.body?.path ?? '');
    const sandbox = ctx.sandboxOf(req);
    const target = relPath ? resolveInSandbox(sandbox, relPath) : sandbox;
    if (!existsSync(target)) {
      res.status(404).json({ error: '路径不存在' });
      return;
    }
    openInExplorer(target);
    res.json({ ok: true, path: relPath || '.' });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
}

export function registerFileRoutes(app: Express, deps: RouteDeps): void {
  const ctx: FileCtx = { deps, kernel: deps.kernel, sandboxOf: (req) => requestWorkspace(req, deps) };
  app.get('/api/files/tree', (req, res) => handleTree(ctx, req, res));
  // ---------- 文件（沙箱内） ----------
  app.get('/api/files', (req, res) => handleListFiles(ctx, req, res));
  app.get('/api/files/read', (req, res) => handleReadFile(ctx, req, res));
  app.post('/api/files/write', (req, res) => handleWriteFile(ctx, req, res));
  // 文件搜索：递归匹配文件名/相对路径（跳过 node_modules/.git/dist，上限 200 条）
  app.get('/api/files/search', (req, res) => handleSearchFiles(ctx, req, res));
  // 用系统文件管理器打开沙箱内文件/目录
  app.post('/api/files/open', (req, res) => handleOpenFile(ctx, req, res));
}
