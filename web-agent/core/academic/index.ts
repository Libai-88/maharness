/**
 * core/academic/index.ts —— 学术智能体接线插件（maharness × ARS 融合层）
 *
 * maharness 的适配面：学术技能包 ARS（Academic Research Skills，vendor/academic-research-skills）
 * 是成熟的 Claude Code 技能套件（deep-research / academic-paper / academic-paper-reviewer /
 * academic-pipeline），内容零改动。本插件不复制其方法论，只做三件事把 maharness 对接到它的工作流：
 *  1. 路由：persona 声明触发词 → 技能映射（对应 ARS SKILL.md 的 Trigger Keywords 设计）；
 *  2. 资源契约：技能的多文件资源（agents/ references/ templates/ shared/ scripts/）经
 *     skills 插件的 get_skill / get_skill_file 读取；
 *  3. 编排映射：ARS 的 agent 团队 → maharness 的 run_subagent / run_parallel / run_review，
 *     阶段确认检查点 → 对话轮次（human-in-the-loop 由用户确认，不由 harness 代答）。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from '../../kernel/plugin-api';
import { registerReferenceTools } from './references';

const rootDir = fileURLToPath(new URL('../..', import.meta.url));
const packDir = join(rootDir, 'vendor', 'academic-research-skills');

export default {
  id: 'academic',
  name: '学术智能体（ARS 融合）',
  version: '0.1.0',
  onLoad(ctx) {
    registerReferenceTools(ctx);
    const hasPack = existsSync(join(packDir, 'deep-research', 'SKILL.md'));
    if (!hasPack) {
      ctx.logger.warn('ARS 技能包缺失（vendor/academic-research-skills），仅保留轻量学术路由');
    }

    ctx.register({
      kind: 'persona',
      persona: {
        id: 'academic-routing',
        name: '学术任务路由（ARS）',
        description: '轻量学术任务分流；复杂研究、写作与评审路由到 ARS 技能包',
        priority: 25,
        content: hasPack
          ? [
              '学术任务路由（技能包 vendor/academic-research-skills）：',
              '普通阅读/对比/检索/题录核验 → paper-reading / paper-comparison / paper-discovery / reference-checking 轻量技能；简单任务自主完成，不强制阶段确认。',
              '仅当用户明确要求复杂研究、系统综述、正式写作或审稿时才走 ARS：深度研究/PRISMA→deep-research；写作/投稿→academic-paper；评审→academic-paper-reviewer；端到端全流程→academic-pipeline；拿不准先 list_skills。命中即 get_skill 读全文，不凭记忆执行。',
              '技能内相对路径用 get_skill_file 读取；文件名以 list_dir 或错误信息中的可用清单为准；长文档先 grep 定位章节。',
              '要求派发 agent 时，先读 agents/<name>_agent.md，再按职责调 run_subagent；独立子任务用 run_parallel；正式评审按技能定义的多席位执行，run_review 只做补充自查。',
              '阶段推进前等用户确认；引用须可溯源（DOI/arXiv/期刊页），不虚构数据或核验结果。校验脚本用 powershell_execute 运行（位于技能包 scripts/）；Python 不可用要如实说明降级。产物写当前工作区；长流程可建 plan 逐段推进。',
            ].join('\n')
          : '普通学术任务按需读取轻量技能：读懂论文→paper-reading；比较资料→paper-comparison；查找文献→paper-discovery；整理核验参考文献→reference-checking。简单任务自主完成，不强制阶段确认。引用须可溯源，不编造引用、全文阅读、实验数据或核验结果。',
      },
    });

    if (hasPack) {
      ctx.logger.info('学术智能体接线就绪：学术任务路由 persona（priority 25）');
    }
  },
} satisfies Plugin;
