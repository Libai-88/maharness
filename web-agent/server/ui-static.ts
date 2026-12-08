import express from 'express';
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * 生产环境托管前端构建产物。
 * 哈希资源可长缓存；index.html 每次回源，避免升级后仍加载旧入口。
 */
export function mountUi(app: express.Express, uiDist: string): void {
  if (!existsSync(uiDist)) return;

  app.use(
    express.static(uiDist, {
      etag: true,
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
        else if (filePath.includes(`${sep}assets${sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    }),
  );

  app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(join(uiDist, 'index.html'));
  });
}
