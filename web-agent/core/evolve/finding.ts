import type { ProposalRepo } from './proposals';
import type { FindingInput, ProposalMeta } from './types';

function verificationLines(verification: FindingInput['verification']): string[] {
  if (!verification) return [];
  return [
    '## 验证快照',
    '',
    `- 状态：${verification.status === 'verified' ? '已验证回归' : '仅复盘证据（人工采纳前需补回归）'}`,
    ...(verification.runId ? [`- 验证运行：${verification.runId}`] : []),
    ...(verification.signature ? [`- 闭环签名：${verification.signature}`] : []),
    `- 检查时间：${new Date(verification.checkedAt).toISOString()}`,
    '',
  ];
}

/** 从体验 finding 生成技能提案；只写提案，不自动采纳。 */
export function proposeFromFinding(repo: ProposalRepo, input: FindingInput, tenantId = 'default'): ProposalMeta | undefined {
  const name = input.name.replace(/[^\w.\u4e00-\u9fa5-]/g, '').slice(0, 60);
  if (!name) return undefined;
  const description = input.description.trim().slice(0, 300);
  const reason = input.reason.trim().slice(0, 300);
  const body = [
    `# ${name}`,
    '',
    '## 何时使用',
    '',
    `当任务再次出现以下体验摩擦时使用：${description}`,
    '',
    '## 执行要求',
    '',
    '1. 先确认当前用户目标、授权工作区和工具能力，不沿用旧运行中的过时状态。',
    `2. 按本技能处理该 ${input.severity} 体验问题；采纳前由人类补全可执行步骤，模型不得自行将提案视为已修复。`,
    '3. 完成前核对运行事实、产物可用性、来源定位和实际副作用。',
    '',
    '## 回归要求',
    '',
    `- 体验问题：${input.findingId}`,
    ...(input.regressionId ? [`- 回归案例：${input.regressionId}`] : []),
    `- 来源运行：${input.sourceRunIds.join(', ') || '未记录'}`,
    `- 证据：${input.evidenceRefs.join(', ') || '未记录'}`,
    '',
    ...verificationLines(input.verification),
    '## 禁止事项',
    '',
    '- 不自动批准副作用、不篡改事实、不把本提案当作已采纳规则。',
    '- 未经过回归或人工验证，不宣称问题已经修复。',
    '',
  ].join('\n');
  return (
    repo.upsert({
      signals: ['AI用户体验', input.severity],
      name,
      description,
      reason,
      body,
      question: description,
      evidence: JSON.stringify({
        findingId: input.findingId,
        sourceRunIds: input.sourceRunIds,
        evidenceRefs: input.evidenceRefs,
        regressionId: input.regressionId,
        verification: input.verification,
      }),
      tenantId,
    }) ?? undefined
  );
}
