/**
 * core/evolve/index.ts —— 自进化：任务后技能提案
 * 触发（agent.run.finished 的三个信号）：
 *   1. 用户强调：问题里出现「记住/以后都/不要再/必须/约定」等规则性表述 → 值得固化为技能；
 *   2. 高失败环节：本次 run 工具失败 ≥N 次，或同一工具跨 run 累计失败超阈值；
 *   3. 重复任务：与历史问题高度相似（bigram Dice）的问题再次出现。
 * 产出：data/skill-proposals/<id>.md（SKILL.md 形状草稿 + 提案元数据），
 *      等用户「采纳」才写入 data/skills/（skills 插件的 user 源），拒绝则归档。
 * 边界：只写 proposals/skills 目录，绝不自动改写任何既有技能或代码。
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from '../../kernel/plugin-api';
import { registerEvolveHooks } from './hooks';
import { createProposalRepo } from './proposals';
import { createEvolveService } from './service';
import { createEvolveState } from './state';
import { registerProposeTool } from './tools';

export default {
  id: 'evolve',
  name: '自进化提案',
  version: '0.1.0',
  onLoad(ctx) {
    const enabled = ctx.config.get<boolean>('evolve.enabled', true);
    const auto = ctx.config.get<boolean>('evolve.autoProposals', true);
    const minFailures = Math.max(2, ctx.config.get<number>('evolve.minToolFailures', 2));
    const dir = join(ctx.paths.data, 'skill-proposals');
    mkdirSync(dir, { recursive: true });

    const store = createEvolveState(ctx, dir);
    const repo = createProposalRepo(ctx, dir, store);
    const skillsHandle = ctx.inject('service:skills');
    const skills = () => skillsHandle.value as { invalidateCache?: () => void } | undefined;
    const service = createEvolveService(ctx, { repo, store, skills });
    ctx.register({ kind: 'service', service: { id: 'evolve', instance: service } });
    registerProposeTool(ctx, repo);
    registerEvolveHooks(ctx, { repo, store, enabled, auto, minFailures });

    const pending = repo.load().filter((proposal) => proposal.status === 'pending').length;
    ctx.logger.info(`自进化就绪：${auto ? 'run 结束自动提案' : '自动提案已关闭'}，待确认提案 ${pending} 条（${dir}）`);
  },
} satisfies Plugin;
