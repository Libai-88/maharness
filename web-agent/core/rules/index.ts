/**
 * core/rules/index.ts —— 用户规则系统（全局规则 + 项目规则 + 策略规则）
 * 提示规则：data/rules/*.md（全局）与 AGENTS.md / CLAUDE.md / .claude/CLAUDE.md /
 *          .maharness/rules/*.md（项目）→ 注册为「用户规则」persona 层（priority 40，
 *          排在插件自述之前）；persona 集变化会触发主提示词自动重装，故规则文件改完即生效。
 * 策略规则：data/rules.json 与 <workspace>/.maharness/rules.json → 在 agent.before_tool 上
 *          执行 allow / deny / require-approval（allow 跳过审批门并在 Trace 留痕）。
 * 重载：5s 轮询 mtime 指纹 + sandboxRoot 切换 + rules.* 配置变更。
 */
import { join } from 'node:path';
import type { Plugin, PluginContext, RuleResolution } from '../../kernel/plugin-api';
import {
  dryRunPolicy,
  loadPromptRules,
  loadPolicyRules,
  rulesSignature,
  matchPolicy,
  type PolicyRule,
  type RuleSource,
} from '../../kernel/core-sdk/content';
import { auditRules, buildRulesListData, recordRuleInjections, type RuleSourceUsage } from './audit';

/** agent.before_tool 钩子负载中本插件用到的字段（与 core/chat/agent.ts 的 AgentHookCtx 对齐） */
interface BeforeToolCtx {
  sandboxRoot?: string;
  tenantId?: string;
  runId?: string;
  tool?: { name: string; args: unknown };
  blocked?: boolean;
  blockReason?: string;
  policyApproved?: boolean;
  forceApproval?: boolean;
  forceApprovalReason?: string;
}

const PREAMBLE = '用户规则（优先级高于插件自述，低于 harness 硬性安全边界；与规则冲突时说明无法执行的部分，不要静默忽略）：';
const POLL_MS = 5_000;

function mountUserRulesPersona(ctx: Pick<PluginContext, 'register'>, text: string): () => void {
  return ctx.register({
    kind: 'persona',
    persona: {
      id: 'user-rules',
      name: '用户规则',
      description: '全局与项目自定义规则（AGENTS.md / CLAUDE.md / data/rules）',
      priority: 40,
      tier: 'user',
      content: `${PREAMBLE}\n\n${text}`,
    },
  });
}

function inheritancePreview(ctx: Pick<PluginContext, 'config' | 'paths'>, dataDir: string, maxChars: number, workspaceRoot?: string) {
  // 跨工作区继承预览：合并全局与指定工作区规则，不落盘。
  const projectRoot = workspaceRoot || ctx.config.get<string>('sandboxRoot', ctx.paths.root);
  const preview = loadPromptRules({ dataDir, projectRoot, maxChars });
  return {
    projectRoot,
    promptChars: preview.text.length,
    estimatedTokens: Math.ceil(preview.text.length / 4),
    truncated: preview.truncated,
    sources: preview.sources,
    resolution: preview.resolution,
    preview: preview.text.slice(0, 4000),
    mergeOrder: ['global:data/rules/*.md', 'project:AGENTS.md/CLAUDE.md/.claude/CLAUDE.md/.maharness/rules/*.md'],
  };
}

export default {
  id: 'rules',
  name: '用户规则',
  version: '0.1.0',
  onLoad(ctx) {
    const enabled = ctx.config.get<boolean>('rules.enabled', true);
    const policyEnabled = ctx.config.get<boolean>('rules.policyEnabled', true);
    const maxChars = Math.max(1000, ctx.config.get<number>('rules.maxChars', 12_000));
    const dataDir = ctx.paths.data;

    let promptText = '';
    let sources: RuleSource[] = [];
    let policy: PolicyRule[] = [];
    let errors: string[] = [];
    let resolution: RuleResolution = { schemaVersion: 1, applied: [], ignored: [], conflicts: [] };
    let sig = '';
    let unregisterPersona: (() => void) | null = null;
    const usage: Record<string, RuleSourceUsage> = {};

    function publish(): void {
      unregisterPersona?.();
      unregisterPersona = null;
      if (!enabled || !promptText) return;
      unregisterPersona = mountUserRulesPersona(ctx, promptText);
      recordRuleInjections(sources, resolution, usage);
    }

    function refresh(force = false): boolean {
      const projectRoot = ctx.config.get<string>('sandboxRoot', ctx.paths.root);
      const r = loadPromptRules({ dataDir, projectRoot, maxChars });
      const next = rulesSignature(r.sources);
      if (!force && next === sig) return false;
      const p = loadPolicyRules([join(dataDir, 'rules.json'), join(projectRoot, '.maharness', 'rules.json')]);
      sig = next;
      promptText = r.text;
      sources = r.sources;
      policy = p.rules;
      errors = p.errors;
      resolution = r.resolution;
      publish();
      ctx.logger.info(
        `规则已生效：${r.sources.filter((s) => s.exists).length} 个来源 / ${r.text.length} 字符 / 策略 ${p.rules.length} 条${p.errors.length ? ` / ${p.errors.length} 个策略文件解析失败` : ''}`,
      );
      return true;
    }
    refresh(true);

    const timer = setInterval(() => {
      try {
        refresh();
      } catch {
        /* 轮询失败等下一轮 */
      }
    }, POLL_MS);
    (timer as { unref?: () => void }).unref?.();
    ctx.watchConfig('sandboxRoot', () => refresh(true));
    ctx.watchConfig('rules.*', () => refresh(true));

    ctx.on('agent.before_tool', (e) => {
      const data = e.data as BeforeToolCtx | undefined;
      if (!policyEnabled || !data?.tool) return;
      const effectivePolicy =
        data.runId && data.sandboxRoot
          ? loadPolicyRules([join(dataDir, 'rules.json'), join(data.sandboxRoot, '.maharness', 'rules.json')]).rules
          : policy;
      const hit = matchPolicy(effectivePolicy, data.tool.name, data.tool.args);
      if (!hit) return;
      if (hit.effect === 'deny') {
        data.blocked = true;
        data.blockReason = `已被用户策略规则拒绝（${hit.id}${hit.reason ? `：${hit.reason}` : ''}）`;
        return;
      }
      if (hit.effect === 'allow') data.policyApproved = true;
      if (hit.effect === 'require-approval') {
        data.forceApproval = true;
        data.forceApprovalReason = `用户策略规则要求审批（${hit.id}${hit.reason ? `：${hit.reason}` : ''}）`;
      }
    });

    ctx.register({
      kind: 'service',
      service: {
        id: 'rules',
        instance: {
          /** 子代理/并行/评审继承主会话用户规则 */
          promptBlock: (): string => (enabled ? promptText : ''),
          sources: () => sources,
          resolution: () => resolution,
          policy: () => policy,
          errors: () => errors,
          reload: () => refresh(true),
          audit: () => auditRules(sources, resolution, usage),
          previewInheritance: (workspaceRoot?: string) => inheritancePreview(ctx, dataDir, maxChars, workspaceRoot),
          paths: () => ({
            globalDir: join(dataDir, 'rules'),
            globalPolicy: join(dataDir, 'rules.json'),
            projectRoot: ctx.config.get<string>('sandboxRoot', ctx.paths.root),
          }),
        },
      },
    });

    ctx.register({
      kind: 'tool',
      tool: {
        version: '2.0.0',
        permissions: ['workspace.read'],
        name: 'list_rules',
        risk: 'low',
        costHint: 'low',
        sideEffect: 'read',
        output: '{sources, promptChars, policy, errors, resolution}',
        outputSchema: {
          type: 'object',
          required: ['sources', 'promptChars', 'policy', 'errors', 'resolution'],
          properties: {
            sources: { type: 'array' },
            promptChars: { type: 'integer' },
            policy: { type: 'array' },
            errors: { type: 'array' },
            resolution: { type: 'object' },
          },
        },
        description: '查看当前生效的规则来源、去重裁决与策略规则。用户问「你遵守哪些规则/项目有什么约定」时调一次即可。',
        parameters: { type: 'object', properties: {} },
        async handler() {
          refresh();
          return { ok: true, data: buildRulesListData({ sources, promptChars: promptText.length, policy, errors, resolution, usage }) };
        },
      },
    });

    ctx.register({
      kind: 'tool',
      tool: {
        version: '2.0.0',
        permissions: ['workspace.read'],
        name: 'check_policy',
        risk: 'low',
        costHint: 'low',
        sideEffect: 'read',
        output: '{tool, decision, ruleId?, reason?, matched, candidate?}',
        outputSchema: {
          type: 'object',
          required: ['tool', 'decision', 'matched'],
          properties: {
            tool: { type: 'string' },
            decision: { type: 'string' },
            matched: { type: 'boolean' },
            ruleId: { type: 'string' },
            reason: { type: 'string' },
            changed: { type: 'boolean' },
            candidate: { type: 'object' },
            diff: { type: 'array' },
            issues: { type: 'array' },
          },
        },
        description:
          '模拟一次工具调用的策略判定：返回 allow / deny / require-approval / default 与命中的规则。传入 candidate 时只读对比候选策略，不落盘、不执行工具。',
        parameters: {
          type: 'object',
          properties: {
            tool: { type: 'string', description: '工具名，如 write_file' },
            args: { description: '可选：模拟的工具参数（用于 argPattern/pathPattern）' },
            candidate: {
              type: 'array',
              description: '可选：候选策略规则数组；提供时返回当前与候选的判定差异',
              items: { type: 'object' },
            },
          },
          required: ['tool'],
        },
        async handler(args: { tool?: string; args?: unknown; candidate?: PolicyRule[] }) {
          refresh();
          const tool = String(args.tool ?? '').trim();
          if (!tool) return { ok: false, error: '缺少 tool' };
          if (Array.isArray(args.candidate)) {
            const result = dryRunPolicy(policy, args.candidate, [{ tool, args: args.args ?? {} }]);
            return {
              ok: true,
              data: {
                tool,
                matched: result.current[0]?.matched ?? false,
                decision: result.current[0]?.decision ?? 'default',
                ruleId: result.current[0]?.ruleId,
                reason: result.current[0]?.reason,
                changed: result.changed,
                diff: result.diff,
                candidate: result.probes[0]?.candidate,
                issues: result.issues,
              },
            };
          }
          const hit = matchPolicy(policy, tool, args.args ?? {});
          return {
            ok: true,
            data: {
              tool,
              matched: !!hit,
              decision: hit?.effect ?? 'default',
              ruleId: hit?.id,
              reason: hit?.reason ?? (hit ? undefined : '没有命中策略规则，使用默认审批/权限判定'),
            },
          };
        },
      },
    });

    ctx.logger.info(
      `规则系统就绪：提示规则 ${promptText.length} 字符 / 策略规则 ${policy.length} 条（全局 ${join(dataDir, 'rules')}，项目 AGENTS.md·CLAUDE.md·.maharness/rules）`,
    );
  },
} satisfies Plugin;
