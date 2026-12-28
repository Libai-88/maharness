/**
 * core/blackboard/index.ts —— 会话级共享黑板入口。
 * 存储、TTL 与冲突写策略在 engine.ts；工具注册在 tools.ts。
 */
import { join } from 'node:path';
import type { Plugin } from '../../kernel/plugin-api';
import { createBlackboardService } from './engine';
import { registerBlackboardTools } from './tools';

export type {
  BlackboardEntry,
  BlackboardPutOptions,
  BlackboardPutResult,
  BlackboardService,
  BlackboardWriteStrategy,
} from './engine';

export default {
  id: 'blackboard',
  name: '共享黑板',
  version: '0.1.0',
  onLoad(ctx) {
    const { service, sessionCount } = createBlackboardService(join(ctx.paths.data, 'blackboard.json'));
    ctx.register({ kind: 'service', service: { id: 'blackboard', instance: service } });
    ctx.register({
      kind: 'persona',
      persona: {
        id: 'blackboard-rules',
        name: '共享黑板使用规则',
        description: '约束多代理共享结构化中间结果',
        priority: 7,
        content: [
          '共享黑板使用规则：',
          '需要复用的中间结果用 blackboard_put / blackboard_get 共享；只放结构化结论、证据或路径，不放密钥或大段原文。',
        ].join('\n'),
      },
    });
    registerBlackboardTools(ctx, service);
    const timer = setInterval(() => service.purgeExpired(), 5 * 60 * 1000);
    timer.unref?.();
    ctx.logger.info(`共享黑板就绪：put / get / list / delete / purge（TTL + LWW/merge/keep-both；会话 ${sessionCount()} 个）`);
  },
} satisfies Plugin;
