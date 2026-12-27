/**
 * server/routes/skills-manage.ts —— 技能安装 / 导入 / 卸载
 *
 * 从 skills.ts 拆出：这三个端点都带文件系统写操作，放在一起便于安全审计，
 * 也避免 registerSkillRoutes 的单函数行数继续膨胀。
 */
import type { Express } from 'express';
import { existsSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { RouteDeps } from './shared';
import { importSkillFolder, SkillImportLimitError } from '../skills-import';
import { createInstallReviewHook, handleSkillReviewError, stageAndPublishLocalSkill } from '../skills-install-review';

type SkillService = { invalidateCache?: () => void } | undefined;

export interface SkillManageContext {
  /** 解析 skills 插件的服务对象；插件未运行时返回 undefined。 */
  getSkillsService: () => SkillService;
}

/** 市场安装 + 卸载：只做目录拷贝/删除，不做来源解析。 */
export function registerSkillInstallRoutes(app: Express, deps: RouteDeps, ctx: SkillManageContext): void {
  const { kernel } = deps;
  const marketDir = join(kernel.rootDir, 'market');
  const userSkillsDir = join(kernel.paths.data, 'skills');

  app.post('/api/skills/install', async (req, res) => {
    const name = String(req.body?.name ?? '').replace(/[^\w\u4e00-\u9fa5-]/g, '');
    if (!name) return res.status(400).json({ error: '缺少技能名' });
    const src = join(marketDir, name);
    if (!existsSync(join(src, 'SKILL.md'))) return res.status(404).json({ error: `市场中不存在技能: ${name}` });
    const dest = join(userSkillsDir, name);
    if (existsSync(dest)) return res.status(400).json({ error: `技能已安装: ${name}` });
    const reviewStaging = createInstallReviewHook({
      dataDir: kernel.paths.data,
      kernel,
      acknowledgeRisk: req.body?.acknowledgeRisk === true,
    });
    try {
      stageAndPublishLocalSkill({ src, name, userSkillsDir, dataDir: kernel.paths.data, reviewStaging });
    } catch (error) {
      if (handleSkillReviewError(res, error)) return;
      return res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
    try {
      ctx.getSkillsService()?.invalidateCache?.();
      await kernel.plugins.reload('skills');
    } catch (err) {
      rmSync(dest, { recursive: true, force: true });
      return res.status(500).json({ error: `技能安装失败（重载插件出错）: ${err instanceof Error ? err.message : String(err)}` });
    }
    res.json({ ok: true, name });
  });

  app.post('/api/skills/:name/uninstall', async (req, res) => {
    const name = String(req.params.name).replace(/[^\w\u4e00-\u9fa5-]/g, '');
    const dest = join(userSkillsDir, name);
    if (!existsSync(dest)) return res.status(404).json({ error: `技能未安装: ${name}` });
    rmSync(dest, { recursive: true, force: true });
    ctx.getSkillsService()?.invalidateCache?.();
    await kernel.plugins.reload('skills');
    res.json({ ok: true, name });
  });
}

/** 从本机文件夹导入技能：先 staging 再 rename，拒绝 symlink，失败不留半成品。 */
export function registerSkillImportRoute(app: Express, deps: RouteDeps, ctx: SkillManageContext): void {
  const { kernel } = deps;
  const userSkillsDir = join(kernel.paths.data, 'skills');

  app.post('/api/skills/import', async (req, res) => {
    const path = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
    if (process.env.MAHARNESS_MODE === 'remote' || !isAbsolute(path)) {
      return res.status(400).json({ error: '请选择本机技能文件夹' });
    }
    const service = ctx.getSkillsService();
    if (!service?.invalidateCache) return res.status(503).json({ error: '技能系统未运行' });
    const abort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abort.abort();
    };
    res.on('close', onClose);
    try {
      const result = await importSkillFolder({
        sourcePath: path,
        userSkillsDir,
        dataDir: kernel.paths.data,
        signal: abort.signal,
        reviewStaging: createInstallReviewHook({
          dataDir: kernel.paths.data,
          kernel,
          acknowledgeRisk: req.body?.acknowledgeRisk === true,
        }),
      });
      service.invalidateCache();
      return res.json({ ok: true, ...result });
    } catch (error) {
      if (handleSkillReviewError(res, error)) return;
      if (abort.signal.aborted) return res.status(499).json({ error: '技能导入已取消' });
      const status = error instanceof SkillImportLimitError ? error.status : 400;
      return res.status(status).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      res.off('close', onClose);
    }
  });
}
