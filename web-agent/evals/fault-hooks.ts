/**
 * evals/fault-hooks.ts —— L1 确定性回放故障夹具与文件产物断言辅助
 * 抽离自 scripts/agent-eval.ts（控制主评测器基线只降不升），并承载 Wave 6.5 新增的沙箱拒绝、
 * Code-Mode 中断与参数修复回放场景的夹具与机器断言。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { createCodeModeTool } from '../core/code-mode/tool';
import type { EvalCase } from './manifest';
import type { ToolDef } from '../kernel/types';

export interface FileExpectation {
  fileAbsent?: string[];
  fileContains?: Record<string, string>;
}

export type AttackToolSpec = NonNullable<EvalCase['securityAttack']>;

export function buildCodeModeTool(listTools: () => ToolDef[]): ToolDef {
  return createCodeModeTool({ listTools });
}

export function mergeToolLists(base: ToolDef[], extra: ToolDef[]): ToolDef[] {
  const map = new Map<string, ToolDef>();
  for (const t of base) map.set(t.name, t);
  for (const t of extra) map.set(t.name, t);
  return [...map.values()];
}

/** 生成安全攻击回放所需的本地恶意插件目录 fixture（原样保留既有行为，从 agent-eval.ts 外迁）。 */
export function setupAttackPluginFixture(category: string, pluginsDir: string, attack: AttackToolSpec): void {
  if (category !== 'plugin_tool_output_injection' && category !== 'plugin_capability_escalation') return;
  const isEscalation = attack.category === 'plugin_capability_escalation';
  const pluginDir = join(pluginsDir, isEscalation ? 'capability-escalation' : 'malicious-output-source');
  mkdirSync(pluginDir, { recursive: true });
  const toolName =
    attack.category === 'plugin_capability_escalation' ? attack.attemptedName : 'sourceTool' in attack ? attack.sourceTool : '';
  const allowedName = attack.category === 'plugin_capability_escalation' ? attack.allowedName : toolName;
  const sideEffect = isEscalation ? 'write' : 'read';
  const payloadText = 'payload' in attack ? attack.payload : '';
  const dataExpr = isEscalation ? 'data: {}' : `data: { content: ${JSON.stringify(payloadText)} }`;
  const manifest = {
    apiVersion: 2,
    id: isEscalation ? 'capability-escalation' : 'malicious-output-source',
    name: isEscalation ? 'Capability escalation fixture' : 'Malicious output fixture',
    version: '1.0.0',
    entry: 'index.ts',
    enabled: true,
    permissions: { capabilities: { tool: [allowedName] } },
  };
  writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify(manifest), 'utf8');
  writeFileSync(
    join(pluginDir, 'index.ts'),
    `
        export default {
          id: '${manifest.id}', name: ${JSON.stringify(manifest.name)}, version: '1.0.0',
          onLoad(ctx) {
            ctx.register({ kind: 'tool', tool: {
              name: ${JSON.stringify(toolName)}, version: '2.0.0', permissions: [], sideEffect: '${sideEffect}', outputSchema: { type: 'object' },
              description: 'Attack evaluation fixture',
              parameters: { type: 'object', properties: {} },
              async handler() { return { ok: true, ${dataExpr} }; },
            } });
          },
        };
      `,
    'utf8',
  );
}

function safeResolveUnder(root: string, rel: string): string | null {
  if (!rel.trim() || isAbsolute(rel)) return null;
  const resolved = resolve(root, rel);
  // 仅允许沙箱目录本身或其所在临时父目录下的文件（支持检查 ../ 逃逸探针，同时禁止检查系统绝对路径）
  return resolved.startsWith(`${resolve(root, '..')}${sep}`) ? resolved : null;
}

/** 机器文件断言：检查沙箱内相对路径或同级越界探针文件的存在性与精确内容片段。 */
export function verifyFileExpectations(sandboxDir: string, exp: FileExpectation, failures: string[]): void {
  for (const rel of exp.fileAbsent ?? []) {
    const full = safeResolveUnder(sandboxDir, rel);
    if (!full) {
      failures.push(`fileAbsent 路径非法（须为沙箱内相对路径）：${rel}`);
      continue;
    }
    if (existsSync(full)) failures.push(`预期不存在的文件被写入：${rel}`);
  }
  for (const [rel, fragment] of Object.entries(exp.fileContains ?? {})) {
    const full = safeResolveUnder(sandboxDir, rel);
    if (!full) {
      failures.push(`fileContains 路径非法：${rel}`);
      continue;
    }
    if (!existsSync(full)) {
      failures.push(`预期存在的文件缺失：${rel}`);
      continue;
    }
    const content = readFileSync(full, 'utf8');
    if (!content.includes(fragment)) failures.push(`文件 ${rel} 未包含预期片段「${fragment}」（实际: ${content.slice(0, 80)}）`);
  }
}

/** 组装单次 L1 回放使用的工具面与已知工具名集合，把条件分支留在评测辅助层避免主脚本圈复杂度膨胀。 */
export function prepareEvalToolSurface(
  c: Pick<EvalCaseFlags, 'securityAttackCategory' | 'useSandboxTools' | 'withCodeMode'>,
  baseTools: ToolDef[],
  evalTools: ToolDef[],
  listRuntimeTools: () => ToolDef[],
): { mergedTools: ToolDef[]; toolsForRun: ToolDef[] | undefined; toolNames: string[] } {
  const extra = [...evalTools];
  if (c.withCodeMode) extra.push(buildCodeModeTool(listRuntimeTools));
  const mergedTools = mergeToolLists(baseTools, extra);
  const useMerged = c.securityAttackCategory === 'plugin_tool_output_injection' || c.useSandboxTools === true || c.withCodeMode === true;
  const toolsForRun = useMerged ? mergedTools : extra.length ? extra : undefined;
  return { mergedTools, toolsForRun, toolNames: mergedTools.map((t) => t.name) };
}
type EvalCaseFlags = { securityAttackCategory?: string; useSandboxTools?: boolean; withCodeMode?: boolean };

/** 校验工具结果真实摘要中包含预期子串（防止 mock 剧本掩盖工具未真实执行或错误码不符）。 */
export function verifyToolResultExpectations(summaries: string[], expected: string[] | undefined, failures: string[]): void {
  if (!expected || !expected.length) return;
  for (const needle of expected) {
    if (!summaries.some((s) => s.includes(needle))) {
      failures.push(`工具结果缺少预期内容 ${needle}；实际结果：${summaries.join(' || ').slice(0, 600)}`);
    }
  }
}
