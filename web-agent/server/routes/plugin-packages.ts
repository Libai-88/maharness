/**
 * server/routes/plugin-packages.ts —— npm / git / 本地 .tgz 插件包安装 API（预检 → 权限确认 → 原子安装）
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Express } from 'express';
import type { RouteDeps } from './shared';
import { classifyPackageSource, DEFAULT_NPM_REGISTRY, OFFICIAL_NPM_REGISTRY } from '../plugin-package/sources';
import { buildPackagePreview } from '../plugin-package/staging-review';
import { checkRegistryConnectivity, installPreviewedPackage, readPackageLock } from '../plugin-package/installer';

function userPluginsDirOf(kernel: RouteDeps['kernel']): string {
  return process.env.AGENT_USER_PLUGINS_DIR || join(kernel.paths.root, 'plugins');
}

export function registerPluginPackageRoutes(app: Express, deps: RouteDeps): void {
  const { kernel } = deps;
  const dataDir = kernel.paths.data;
  const userPluginsDir = userPluginsDirOf(kernel);

  app.get('/api/plugins/packages/presets', (_req, res) => {
    res.json({
      defaultRegistry: DEFAULT_NPM_REGISTRY,
      presets: [
        { label: '国内镜像 npmmirror（推荐）', url: DEFAULT_NPM_REGISTRY },
        { label: 'npm 官方源 registry.npmjs.org', url: OFFICIAL_NPM_REGISTRY },
      ],
      packages: Object.values(readPackageLock(dataDir)),
    });
  });

  app.post('/api/plugins/packages/registry-check', async (req, res) => {
    const registryUrl = String(req.body?.registryUrl ?? DEFAULT_NPM_REGISTRY);
    const result = await checkRegistryConnectivity(registryUrl);
    res.status(result.ok ? 200 : 200).json(result);
  });

  app.post('/api/plugins/packages/preview', async (req, res) => {
    try {
      const source = classifyPackageSource(String(req.body?.source ?? ''));
      const preview = await buildPackagePreview({
        previewId: randomUUID(),
        source,
        registryUrl: req.body?.registryUrl ? String(req.body.registryUrl) : undefined,
        dataDir,
        userPluginsDir,
        kernel,
      });
      res.json({ ok: true, preview });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/plugins/packages/install', async (req, res) => {
    try {
      const result = await installPreviewedPackage({
        previewId: String(req.body?.previewId ?? ''),
        dataDir,
        userPluginsDir,
        kernel,
        allowHighRisk: req.body?.allowHighRisk === true,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}
