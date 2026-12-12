/**
 * server/routes/skills-manage.ts —— 技能安装 / 导入 / 卸载
 *
 * 从 skills.ts 拆出：这三个端点都带文件系统写操作，放在一起便于安全审计，
 * 也避免 registerSkillRoutes 的单函数行数继续膨胀。
 */
import type { Express } from 'express';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import type { RouteDeps } from './shared';
import { fmString, parseFrontMatter } from '../../kernel/frontmatter';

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
    const name = String(req.body?.name ?? '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!name) return res.status(400).json({ error: '缺少技能名' });
    const src = join(marketDir, name);
    if (!existsSync(join(src, 'SKILL.md'))) return res.status(404).json({ error: `市场中不存在技能: ${name}` });
    const dest = join(userSkillsDir, name);
    if (existsSync(dest)) return res.status(400).json({ error: `技能已安装: ${name}` });
    mkdirSync(userSkillsDir, { recursive: true });
    cpSync(src, dest, { recursive: true });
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
    const name = String(req.params.name).replace(/[^a-zA-Z0-9_-]/g, '');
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

  app.post('/api/skills/import', (req, res) => {
    const path = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
    if (process.env.MAHARNESS_MODE === 'remote' || !isAbsolute(path)) {
      return res.status(400).json({ error: '请选择本机技能文件夹' });
    }
    const service = ctx.getSkillsService();
    if (!service?.invalidateCache) return res.status(503).json({ error: '技能系统未运行' });
    let staging: string | undefined;
    try {
      if (lstatSync(path).isSymbolicLink()) throw new Error('技能文件夹不能是符号链接');
      const source = realpathSync(path);
      const guide = join(source, 'SKILL.md');
      if (!lstatSync(guide).isFile()) throw new Error('文件夹必须包含 SKILL.md');
      const meta = parseFrontMatter(readFileSync(guide, 'utf8'));
      const name = fmString(meta.data, 'name') || basename(source);
      if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('技能名称仅支持字母、数字、连字符和下划线');
      const destination = join(userSkillsDir, name);
      const collision =
        existsSync(destination) ||
        (existsSync(userSkillsDir) && readdirSync(userSkillsDir).some((entry) => entry.toLowerCase() === name.toLowerCase()));
      if (collision) throw new Error(`技能已安装: ${name}`);
      mkdirSync(userSkillsDir, { recursive: true });
      staging = mkdtempSync(join(kernel.paths.data, 'skill-import-'));
      const staged = join(staging, name);
      cpSync(source, staged, {
        recursive: true,
        filter: (entry) => {
          const info = lstatSync(entry);
          if (!info.isFile() && !info.isDirectory()) throw new Error('技能文件夹必须由普通文件和目录组成');
          return true;
        },
      });
      renameSync(staged, destination);
      service.invalidateCache();
      return res.json({ ok: true, name });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (staging) rmSync(staging, { recursive: true, force: true });
    }
  });
}
