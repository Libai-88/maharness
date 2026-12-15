import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginContext } from '../../kernel/plugin-api';
import type { ProposalRepo } from './proposals';
import { fmString, parseFrontMatter } from './sdk';
import type { EvolveStateStore } from './state';

export interface AcceptanceDeps {
  ctx: PluginContext;
  repo: ProposalRepo;
  store: EvolveStateStore;
  skills(): { invalidateCache?: () => void } | undefined;
}

export function acceptProposal(id: string, tenantId: string, deps: AcceptanceDeps): { ok: boolean; error?: string; name?: string } {
  const file = deps.store.proposalFile(id);
  if (!file) return { ok: false, error: '提案 id 非法' };
  if (!existsSync(file)) return { ok: false, error: '提案不存在' };
  const md = readFileSync(file, 'utf-8');
  const fm = parseFrontMatter(md);
  if ((fmString(fm.data, 'tenant-id') || 'default') !== tenantId) return { ok: false, error: '提案不属于当前租户' };
  const name = fmString(fm.data, 'name').replace(/[^\w.\u4e00-\u9fa5-]/g, '');
  if (!name) return { ok: false, error: '提案缺少 name' };
  const userDir = join(deps.ctx.paths.data, 'skills', name);
  if (existsSync(join(userDir, 'SKILL.md'))) return { ok: false, error: `同名技能已存在: ${name}` };
  mkdirSync(userDir, { recursive: true });
  const description = fmString(fm.data, 'description').replace(/\r?\n/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  writeFileSync(join(userDir, 'SKILL.md'), `---\nname: "${name}"\ndescription: "${description}"\n---\n\n${fm.body}`, 'utf-8');
  const meta = deps.repo.load(tenantId).find((proposal) => proposal.id === id);
  if (meta) {
    meta.status = 'accepted';
    meta.updatedAt = Date.now();
    deps.repo.write(meta, fm.body);
  }
  deps.skills()?.invalidateCache?.();
  deps.ctx.bus.emit({ type: 'evolve.accepted', data: { id, name, tenantId }, ts: Date.now() });
  return { ok: true, name };
}

export function rejectProposal(id: string, tenantId: string, deps: AcceptanceDeps): { ok: boolean; error?: string } {
  const file = deps.store.proposalFile(id);
  if (!file) return { ok: false, error: '提案 id 非法' };
  if (!existsSync(file)) return { ok: false, error: '提案不存在' };
  const meta = deps.repo.load(tenantId).find((proposal) => proposal.id === id);
  if (!meta) return { ok: false, error: '提案不属于当前租户' };
  meta.status = 'rejected';
  meta.updatedAt = Date.now();
  deps.repo.write(meta, parseFrontMatter(readFileSync(file, 'utf-8')).body);
  return { ok: true };
}

export function removeProposal(id: string, tenantId: string, deps: AcceptanceDeps): { ok: boolean } {
  const file = deps.store.proposalFile(id);
  if (!file) return { ok: false };
  if (!deps.repo.load(tenantId).some((proposal) => proposal.id === id)) return { ok: false };
  rmSync(file, { force: true });
  return { ok: true };
}
