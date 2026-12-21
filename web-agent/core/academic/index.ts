/**
 * Academic task routing plugin.
 * Routes lightweight academic tasks to the bundled skills and delegates complex
 * research, writing, review, and end-to-end work to the ARS skill pack.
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
              '关键事实、数字和结论应有精确来源定位；区分题录、摘要与全文证据，标明范围、冲突和未获得证据。按需读取技能全文，不凭记忆执行。',
              '复杂研究、系统综述、正式写作或审稿按需路由至 deep-research、academic-paper、academic-paper-reviewer；端到端流程路由至 academic-pipeline。先读取对应技能全文，不凭记忆执行。',
              '技能内相对路径用 get_skill_file 读取；文件名以 list_dir 或错误信息中的可用清单为准；长文档先 grep 定位章节。',
              '引用须可溯源，不虚构数据或核验结果。长流程可分段保存草稿，恢复时核对来源版本；导出前检查报告与引用。',
            ].join('\n')
          : '普通学术任务按需读取轻量技能：读懂论文→paper-reading；比较资料→paper-comparison；查找文献→paper-discovery；整理核验参考文献→reference-checking。简单任务自主完成，不强制阶段确认。关键事实和结论应可溯源，并区分题录、摘要与全文证据；不编造引用或核验结果。',
      },
    });

    if (hasPack) {
      ctx.logger.info('学术智能体接线就绪：学术任务路由 persona（priority 25）');
    }
  },
} satisfies Plugin;
