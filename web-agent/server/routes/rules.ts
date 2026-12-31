/**
 * server/routes/rules.ts —— 用户规则管理（读写全局/项目规则文件与策略规则）
 * 安全：只在「data/rules 目录」「工作区内候选文件」「rules.json」三类路径内读写，
 *      路径必须落在允许目录内（防任意写），写入走原子替换。
 *
 * A6-3 收口（策略注入旁路审批门）：
 *  · 变更类方法（PUT）本身受 `x-maharness-token` 门管辖（见 server/index.ts）；
 *  · 另加一层与 token 无关的内容门：**通配 allow**（tool 为 `*`/`**`/`?*` 这类纯通配、
 *    effect 为 allow）等于一次性关掉整个审批机制，是这条旁路的教科书形态
 *    （`{tool:"*",effect:"allow"}` 一条即成）。经 HTTP 写入必须显式确认：
 *    请求体带 `confirm:true`，或环境变量 MAHARNESS_ALLOW_BLANKET_ALLOW=1；
 *    否则 400 + 中文说明（想放行具体工具请写工具名/glob，别用纯通配）。
 *  · 直接编辑 data/rules.json 文件仍然可行——那是文件权限层面的既有事实（本机同权限进程
 *    本就能写它），本门只保证「一次无意的 HTTP 调用」关不掉审批。
 *  · 状态可见：已生效的通配 allow 由 GET /api/security 如实报出（policy.blanketAllow），
 *    前端能显示「当前审批门已被策略整体放行」而不是靠 401/无审批反推。
 */
import type { Express } from 'express';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getChatRuntime, type RouteDeps } from './shared';
import { registerPolicyRoutes } from './rules-policy';
import { atomicWrite, concurrentRuleWrite, withinPath } from './rules-support';
import { isBlanketAllow, isWildcardTool, personaRuleDescriptor, resolveRuleDescriptors, runtimeRuleDescriptor } from '../../kernel/rules';
import type { PolicyRule } from '../../kernel/rules';
import { fileRevisionSync } from '../../kernel/atomic-file';

interface RulesService {
  sources: () => { scope: 'global' | 'project'; file: string; exists: boolean; chars: number }[];
  resolution?: () => import('../../kernel/types').RuleResolution;
  policy: () => PolicyRule[];
  errors: () => string[];
  reload: () => boolean;
  paths: () => { globalDir: string; globalPolicy: string; projectRoot: string };
  promptBlock?: () => string;
}

const SAFE_NAME = /^[\w.\u4e00-\u9fa5-]{1,64}\.md$/;

const queryString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** 规则预览按真实 run 的 activation 过滤；两个参数都不传时保持旧的全量视图。 */
function effectiveRulesActivation(query: Record<string, unknown>): { objective?: string; activeTools?: string[] } | undefined {
  const objective = queryString(query.objective)?.slice(0, 4_000);
  const tools = queryString(query.tools);
  if (objective === undefined && tools === undefined) return undefined;
  return {
    ...(objective === undefined ? {} : { objective }),
    ...(tools === undefined
      ? {}
      : {
          activeTools: tools
            .split(',')
            .map((name) => name.trim())
            .filter(Boolean)
            .slice(0, 200),
        }),
  };
}

export { isBlanketAllow, isWildcardTool };

export {
  blanketAllowIn,
  policyPosture,
  atomicWrite,
  concurrentRuleWrite,
  listPolicyHistory,
  policyHistoryDir,
  snapshotPolicy,
} from './rules-support';

type RulesSvc = () => RulesService | undefined;

function readRuleFile(file: string): string {
  try {
    return readFileSync(file, 'utf-8');
  } catch {
    return '';
  }
}

function handleListRules(svc: RulesSvc, res: import('express').Response): void {
  const s = svc();
  if (!s) {
    res.status(503).json({ error: 'rules 插件未加载' });
    return;
  }
  const p = s.paths();
  const globalNames = existsSync(p.globalDir) ? readdirSync(p.globalDir).filter((f) => f.endsWith('.md')) : [];
  const globalFiles = globalNames.map((f) => ({
    name: f,
    content: readRuleFile(join(p.globalDir, f)),
    revision: fileRevisionSync(join(p.globalDir, f)),
  }));
  const projectFiles = s
    .sources()
    .filter((x) => x.scope === 'project' && x.exists)
    .map((x) => ({ name: x.file, content: readRuleFile(x.file), revision: fileRevisionSync(x.file) }));
  res.json({
    paths: p,
    policy: s.policy(),
    policyRevisions: {
      global: fileRevisionSync(p.globalPolicy),
      project: fileRevisionSync(join(p.projectRoot, '.maharness', 'rules.json')),
    },
    ruleFileRevisions: {
      global: Object.fromEntries(
        [...globalNames, 'maharness.md', 'new-rule.md'].map((name) => [name, fileRevisionSync(join(p.globalDir, name))]),
      ),
      project: Object.fromEntries(
        ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', '.agents/AGENTS.md'].map((name) => [
          name,
          fileRevisionSync(join(p.projectRoot, name)),
        ]),
      ),
    },
    policyFiles: [p.globalPolicy, join(p.projectRoot, '.maharness', 'rules.json')].filter((f) => existsSync(f)),
    errors: s.errors(),
    globalFiles,
    projectFiles,
    promptChars: s.promptBlock?.().length ?? 0,
  });
}

function handleEffectiveRules(
  kernel: RouteDeps['kernel'],
  svc: RulesSvc,
  query: Record<string, unknown>,
  res: import('express').Response,
): void {
  const s = svc();
  const resolved = s?.resolution?.();
  const contextRules = (getChatRuntime(kernel)?.getUserContext?.(effectiveRulesActivation(query)) ?? []).map(personaRuleDescriptor);
  const effective = resolveRuleDescriptors([runtimeRuleDescriptor(), ...contextRules, ...(resolved?.applied ?? [])]);
  res.json({
    schemaVersion: 1,
    precedence: [
      'runtime',
      'current-user-instruction',
      'confirmed-project-or-user-rules',
      'skill-and-plugin-guidance',
      'examples-and-style',
    ],
    applied: effective.applied,
    ignored: [
      ...(resolved?.ignored ?? []),
      ...effective.ignored.filter((rule) => !(resolved?.ignored ?? []).some((item) => item.id === rule.id)),
    ],
    conflicts: [...(resolved?.conflicts ?? []), ...effective.conflicts],
    policy: s?.policy() ?? [],
    errors: s?.errors() ?? [],
  });
}

function writeCheckedRule(res: import('express').Response, file: string, content: string, revision: unknown, s: RulesService): boolean {
  if (!revision || typeof revision !== 'string') {
    res.status(428).json({ error: '保存规则前须携带读取到的文件版本' });
    return false;
  }
  if (revision !== fileRevisionSync(file)) {
    res.status(409).json({ error: '规则文件已被其他写入者修改，请重新读取后再保存' });
    return false;
  }
  try {
    atomicWrite(file, content, revision);
  } catch (error) {
    if (concurrentRuleWrite(res, error)) return false;
    throw error;
  }
  s.reload();
  return true;
}

// 写全局规则文件（data/rules/<name>.md）
function handlePutGlobalRule(svc: RulesSvc, req: import('express').Request, res: import('express').Response): void {
  const s = svc();
  if (!s) {
    res.status(503).json({ error: 'rules 插件未加载' });
    return;
  }
  const name = String(req.params.name);
  if (!SAFE_NAME.test(name)) {
    res.status(400).json({ error: '文件名只能是 中文/字母/数字/._- 且以 .md 结尾' });
    return;
  }
  const content = String(req.body?.content ?? '');
  if (content.length > 200_000) {
    res.status(400).json({ error: '单文件超过 200k 字符' });
    return;
  }
  const dir = s.paths().globalDir;
  const file = join(dir, name);
  if (!withinPath(file, dir)) {
    res.status(400).json({ error: '路径越界' });
    return;
  }
  if (!writeCheckedRule(res, file, content, req.body?.revision, s)) return;
  res.json({ ok: true, file, revision: fileRevisionSync(file) });
}

// 写项目规则文件（只允许 AGENTS.md / CLAUDE.md / .maharness/rules/*.md）
function handlePutProjectRule(svc: RulesSvc, req: import('express').Request, res: import('express').Response): void {
  const s = svc();
  if (!s) {
    res.status(503).json({ error: 'rules 插件未加载' });
    return;
  }
  const root = s.paths().projectRoot;
  const rel = String(req.body?.path ?? 'AGENTS.md').replace(/\\/g, '/');
  const allowed = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', '.agents/AGENTS.md'];
  const ok = allowed.includes(rel) || (rel.startsWith('.maharness/rules/') && SAFE_NAME.test(rel.split('/').pop() ?? ''));
  if (!ok) {
    res.status(400).json({ error: `只允许写入 ${allowed.join(' / ')} 或 .maharness/rules/*.md` });
    return;
  }
  const file = join(root, rel);
  if (!withinPath(file, root)) {
    res.status(400).json({ error: '路径越界' });
    return;
  }
  const content = String(req.body?.content ?? '');
  if (content.length > 200_000) {
    res.status(400).json({ error: '单文件超过 200k 字符' });
    return;
  }
  if (!writeCheckedRule(res, file, content, req.body?.revision, s)) return;
  res.json({ ok: true, file: rel, revision: fileRevisionSync(file) });
}

export function registerRulesRoutes(app: Express, deps: RouteDeps): void {
  const { kernel } = deps;
  const svc: RulesSvc = () => kernel.plugins.resolveService('service:rules') as RulesService | undefined;
  app.get('/api/rules', (_req, res) => handleListRules(svc, res));
  app.get('/api/rules/effective', (req, res) => handleEffectiveRules(kernel, svc, req.query, res));
  // 写全局规则文件（data/rules/<name>.md）
  app.put('/api/rules/global/:name', (req, res) => handlePutGlobalRule(svc, req, res));
  // 写项目规则文件（只允许 AGENTS.md / CLAUDE.md / .maharness/rules/*.md）
  app.put('/api/rules/project', (req, res) => handlePutProjectRule(svc, req, res));
  // 策略规则：整表写入（scope=global → data/rules.json；project → <workspace>/.maharness/rules.json）
  registerPolicyRoutes(app, deps, svc);
}
