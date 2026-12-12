/**
 * server/routes/workspaces.ts —— 工作区（切换热生效：沙箱边界、文件 API、Agent 工具立即跟随）
 *
 * A6-2 收口（危险工作区根）：沙箱根是可被一次 POST 改写的「边界定义者」——
 * 把 sandboxRoot 切到 `C:\` 之后，`kernel/sandbox.ts` 的保护区名单是按**新根**算相对路径的
 * （`C:\Windows\x` → `windows/x`），于是「项目 data/、.env 不可写」这类保护整体失效，
 * 文件写接口等于任意写。所以这里在**登记**与**切换**两个入口都拒绝：
 *   · 文件系统根 / 盘符根（`C:\`、`D:\`、`/`、UNC 根 `\\srv\share`）；
 *   · 家目录本身及其祖先（`os.homedir()`、`C:\Users`——切到这儿等于交出全部用户配置）；
 *   · 操作系统/程序目录（SystemRoot、ProgramFiles、ProgramData、LocalAppData 及其祖先）；
 *   · 层级过浅/过短的路径（末段目录名 <2 字符，如 `C:\a`；或整路径 <4 字符）。
 * 判定纯函数化（assessWorkspaceRoot）并导出：server/index.ts 的种子工作区、切换入口
 * 与测试共用同一口径，不出现「POST 拦住了但 DB 里的老数据仍能切过去」的缝隙——
 * /switch 会对**已登记**路径复检，正是为了兜住修复前就已入库的危险行。
 */
import type { Express } from 'express';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RouteDeps } from './shared';
import { registerWorkspaceFolderRoutes } from './workspace-folders';
import { assessWorkspaceRoot, canonicalWorkspacePath as canonical, workspaceRealPath } from '../workspace-path';

export { assessWorkspaceRoot, isSafeWorkspaceRoot, workspaceRealPath } from '../workspace-path';

/** 列表路由：只读，独立注册以控制 registerWorkspaceRoutes 的长度。 */
function registerWorkspaceListRoute(app: Express, deps: RouteDeps): void {
  const { kernel, store } = deps;
  app.get('/api/workspaces', (_req, res) => {
    const current = resolve(kernel.config.get<string>('sandboxRoot', kernel.rootDir));
    res.json(
      store.listWorkspaces().map((w) => ({
        id: w.id,
        path: w.path,
        name: w.name,
        current: canonical(w.path) === canonical(current),
        // A6-2：修复前就可能登记过盘符根/家目录；这里如实标出，前端可禁用切换并提示删除
        dangerous: !assessWorkspaceRoot(workspaceRealPath(w.path)).ok,
      })),
    );
  });
}

/** 登记路由：路径 realpath 后评估，存真实目录。 */
function registerWorkspaceCreateRoute(app: Express, deps: RouteDeps): void {
  const { kernel, store } = deps;
  app.post('/api/workspaces', (req, res) => {
    const path = String(req.body?.path ?? '').trim();
    if (!path) return res.status(400).json({ error: '缺少路径' });
    const abs = resolve(path);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) return res.status(400).json({ error: '目录不存在或不是目录' });
    // junction / symlink 必须先落到真实目录再评估；否则一个指向 C:\ 的链接可以绕过根判定。
    const real = workspaceRealPath(abs);
    const verdict = assessWorkspaceRoot(real);
    if (!verdict.ok) return res.status(400).json({ error: verdict.message, rule: verdict.rule });
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : undefined;
    const row = store.addWorkspace(real, name);
    res.json({ ...row, current: canonical(real) === canonical(kernel.config.get<string>('sandboxRoot', kernel.rootDir)) });
  });
}

export function registerWorkspaceRoutes(app: Express, deps: RouteDeps): void {
  const { kernel, store } = deps;

  registerWorkspaceFolderRoutes(app);
  registerWorkspaceListRoute(app, deps);
  registerWorkspaceCreateRoute(app, deps);

  app.delete('/api/workspaces/:id', (req, res) => {
    const sessions = store.countSessionsForWorkspace(req.params.id);
    const force = req.query.force === '1' || req.query.force === 'true';
    if (sessions > 0 && !force) {
      return res.status(409).json({
        error: `该工作区仍有 ${sessions} 个会话，删除后会断开这些会话的工作区身份。请先归档/删除会话，或使用 force=1 解绑后删除。`,
        sessions,
      });
    }
    if (!store.removeWorkspace(req.params.id, force)) return res.status(404).json({ error: '工作区不存在' });
    res.json({ ok: true, unboundSessions: sessions });
  });

  app.post('/api/workspaces/switch', (req, res) => {
    const path = String(req.body?.path ?? '').trim();
    if (!path) return res.status(400).json({ error: '缺少路径' });
    const abs = resolve(path);
    // C-S3 白名单：仅接受 workspaces 表已登记的路径——沙箱根不可被一次 POST 任意
    // 改到 C:\ 等任意目录（新增工作区须走 POST /api/workspaces 显式登记）。
    // Windows 大小写不敏感路径语义：resolve 后小写比对。
    const registered = store.listWorkspaces().map((w) => resolve(w.path));
    const requested = workspaceRealPath(abs);
    const match = registered.find((p) => canonical(p) === canonical(requested)) ?? registered.find((p) => canonical(p) === canonical(abs));
    if (!match) {
      return res.status(400).json({ error: '该路径未登记为工作区（请先在工作区列表中添加）', available: registered });
    }
    const real = workspaceRealPath(match);
    // A6-2 切换入口复检：兜住「修复前已入库的危险路径」——登记过也不给切。
    const verdict = assessWorkspaceRoot(real);
    if (!verdict.ok) return res.status(400).json({ error: verdict.message, rule: verdict.rule });
    if (!existsSync(real) || !statSync(real).isDirectory()) return res.status(400).json({ error: '目录不存在或不是目录' });
    // 用户显式切换：必须落盘（config.json），否则重启后回到旧的工作区。
    const previous = kernel.config.get<string>('sandboxRoot', kernel.rootDir);
    kernel.config.setPersistent('sandboxRoot', real);
    if (!kernel.config.persistNow()) {
      kernel.config.set('sandboxRoot', previous);
      return res.status(500).json({ error: '工作区切换未能写入配置文件，请检查 config.json 是否可写' });
    }
    res.json({ ok: true, current: real });
  });
}
