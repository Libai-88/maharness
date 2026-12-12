/**
 * server/routes/workspace-folders.ts —— 本机文件夹浏览（Project/Folder Picker 的后端）
 *
 * 从 workspaces.ts 拆出：只读目录列举 + 可选隐藏目录，不参与工作区登记/切换。
 * 远程模式直接拒绝，避免把服务器目录树暴露给浏览器。
 */
import type { Express } from 'express';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as os from 'node:os';
import { isSafeWorkspaceRoot } from './workspaces';

export function registerWorkspaceFolderRoutes(app: Express): void {
  app.post('/api/workspaces/folders', (req, res) => {
    if (process.env.MAHARNESS_MODE === 'remote') {
      return res.status(403).json({ error: '远程部署请使用服务器上的绝对路径' });
    }
    const path = resolve(typeof req.body?.path === 'string' ? req.body.path : os.homedir());
    try {
      const includeHidden = req.body?.includeHidden === true;
      const folders = readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && (includeHidden || !entry.name.startsWith('.')))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => ({ name: entry.name, path: join(path, entry.name) }));
      res.json({ path, parent: dirname(path), folders, selectable: isSafeWorkspaceRoot(path) });
    } catch {
      res.status(400).json({ error: '无法打开文件夹' });
    }
  });
}
