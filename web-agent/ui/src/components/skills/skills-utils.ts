import type { LockSkill, SkillInfo, SkillProposal, SkillUsageRow } from '../../types';

export const SOURCE_LABEL: Record<SkillInfo['source'], string> = { builtin: '内置', pack: '技能包', user: '用户', project: '工作区' };

export const SOURCE_ORDER: SkillInfo['source'][] = ['builtin', 'project', 'pack', 'user'];

export function matchesSkill(item: { name: string; description?: string }, keyword: string): boolean {
  return !keyword || `${item.name} ${item.description ?? ''}`.toLowerCase().includes(keyword);
}

export function countBySource(installed: SkillInfo[]): Record<SkillInfo['source'], number> {
  const counts: Record<SkillInfo['source'], number> = { builtin: 0, project: 0, pack: 0, user: 0 };
  for (const skill of installed) counts[skill.source] += 1;
  return counts;
}

export function countUsed(installed: SkillInfo[], usage: Record<string, SkillUsageRow>): number {
  return installed.filter((skill) => (usage[skill.name]?.reads ?? 0) > 0).length;
}

export function usageSummary(usage?: SkillUsageRow): string | null {
  if (!usage) return null;
  const parts = [`索引 ${usage.indexShown}`, `读取 ${usage.reads}`];
  if (usage.bodyTokens) parts.push(`${usage.bodyTokens.toLocaleString('zh-CN')} tok`);
  return parts.join(' · ');
}

export function skillMetaRows(skill: SkillInfo): { key: string; label: string; value: string }[] {
  const rows = [{ key: 'source', label: '来源', value: SOURCE_LABEL[skill.source] }];
  if (skill.version) rows.push({ key: 'version', label: '版本', value: `v${skill.version}` });
  if (typeof skill.bodyChars === 'number') {
    rows.push({ key: 'bodyChars', label: '正文字数', value: `${skill.bodyChars.toLocaleString('zh-CN')} 字` });
  }
  if (skill.license) rows.push({ key: 'license', label: '许可', value: skill.license });
  if (skill.requires?.length) rows.push({ key: 'requires', label: '依赖', value: skill.requires.join(' · ') });
  if (skill.allowedTools?.length) rows.push({ key: 'allowedTools', label: '工具', value: skill.allowedTools.join(' · ') });
  if (skill.shadowed?.length) rows.push({ key: 'shadowed', label: '覆盖', value: skill.shadowed.join(' / ') });
  return rows;
}

export function formatTime(value: number): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function bindingMeta(skill: LockSkill): string {
  const parts = [skill.skillPath];
  if (skill.version) parts.push(`v${skill.version}`);
  if (skill.computedHash) parts.push(`sha256 ${skill.computedHash.slice(0, 12)}…`);
  return parts.join(' · ');
}

export function proposalSignals(proposal: SkillProposal): string[] {
  return Array.isArray(proposal.signals) ? proposal.signals : [];
}
