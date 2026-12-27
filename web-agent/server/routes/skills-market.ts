/**
 * server/routes/skills-market.ts —— 在线技能市场（ModelScope 技能中心）搜索与安装
 *
 * 路由只做参数收敛与状态码映射；网络访问、zip 校验与落盘在 server/skills-market.ts。
 * 安装成功后按既有约定失效技能缓存并尽力重载 skills 插件（重载失败时下次加载仍会看到新目录）。
 */
import type { Express } from 'express';
import { join } from 'node:path';
import type { RouteDeps } from './shared';
import { installMarketSkill, SkillMarketError, searchMarketSkills } from '../skills-market';
import { createInstallReviewHook, handleSkillReviewError } from '../skills-install-review';

interface SkillsService {
  invalidateCache?: () => void;
}

export interface SkillMarketContext {
  getSkillsService: () => SkillsService | undefined;
}

function statusOf(error: unknown): number {
  return error instanceof SkillMarketError ? error.status : 500;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function intQuery(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function registerSkillMarketRoutes(app: Express, deps: RouteDeps, ctx: SkillMarketContext): void {
  const { kernel } = deps;
  const userSkillsDir = join(kernel.paths.data, 'skills');

  app.get('/api/skills/market/search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    const page = intQuery(req.query.page, 1, 1, 500);
    const pageSize = intQuery(req.query.pageSize, 20, 1, 50);
    try {
      const result = await searchMarketSkills(query, page, pageSize);
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(statusOf(error)).json({ error: messageOf(error) });
    }
  });

  app.post('/api/skills/market/install', async (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    try {
      const result = await installMarketSkill(id, userSkillsDir, kernel.paths.data, fetch, {
        reviewStaging: createInstallReviewHook({
          dataDir: kernel.paths.data,
          kernel,
          acknowledgeRisk: req.body?.acknowledgeRisk === true,
        }),
      });
      ctx.getSkillsService()?.invalidateCache?.();
      try {
        await kernel.plugins.reload('skills');
      } catch {
        /* 重载失败：下次加载仍会看到新目录 */
      }
      res.json({ ok: true, ...result });
    } catch (error) {
      if (handleSkillReviewError(res, error)) return;
      res.status(statusOf(error)).json({ error: messageOf(error) });
    }
  });
}
