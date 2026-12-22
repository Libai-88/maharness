import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginContext } from '../../kernel/plugin-api';
import { fmList, fmString, parseFrontMatter } from './sdk';
import type { EvolveStateStore } from './state';
import type { ProposalMeta, UpsertInput } from './types';

export interface ProposalRepo {
  load(tenantId?: string): ProposalMeta[];
  write(proposal: ProposalMeta, body: string): void;
  body(id: string): string | null;
  upsert(input: UpsertInput): ProposalMeta | null;
  draftBody(proposal: { name: string; description: string; reason: string }, question: string): string;
}

export function createProposalRepo(ctx: PluginContext, dir: string, store: EvolveStateStore): ProposalRepo {
  return {
    load: (tenantId) => loadProposals(dir, tenantId),
    write: (proposal, body) => writeProposal(dir, proposal, body),
    body: (id) => proposalBody(store, id),
    upsert: (input) => upsertProposal(ctx, dir, store, input),
    draftBody,
  };
}

function loadProposals(dir: string, tenantId?: string): ProposalMeta[] {
  if (!existsSync(dir)) return [];
  const out: ProposalMeta[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.md')) continue;
    try {
      const fm = parseFrontMatter(readFileSync(join(dir, f), 'utf-8'));
      const name = fmString(fm.data, 'name');
      if (!name) continue;
      const owner = fmString(fm.data, 'tenant-id') || 'default';
      if (tenantId && owner !== tenantId) continue;
      out.push({
        id: f.replace(/\.md$/, ''),
        tenantId: owner,
        name,
        description: fmString(fm.data, 'description'),
        reason: fmString(fm.data, 'reason'),
        signals: fmList(fm.data, 'signals'),
        status: (fmString(fm.data, 'status') || 'pending') as ProposalMeta['status'],
        createdAt: Number(fmString(fm.data, 'created-at')) || Date.now(),
        updatedAt: Number(fmString(fm.data, 'updated-at')) || Date.now(),
        seen: Number(fmString(fm.data, 'seen')) || 1,
        question: fmString(fm.data, 'question') || undefined,
        evidence: fmString(fm.data, 'evidence') || undefined,
      });
    } catch {
      /* 坏文件跳过 */
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

function writeProposal(dir: string, proposal: ProposalMeta, body: string): void {
  const file = join(dir, `${proposal.id}.md`);
  const scalar = (value: string): string => `"${value.replace(/\r?\n/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const md = [
    '---',
    `name: ${scalar(proposal.name)}`,
    `tenant-id: ${scalar(proposal.tenantId ?? 'default')}`,
    `description: ${scalar(proposal.description)}`,
    `reason: ${scalar(proposal.reason)}`,
    `signals: ${proposal.signals.join(', ')}`,
    `status: ${proposal.status}`,
    `created-at: ${proposal.createdAt}`,
    `updated-at: ${proposal.updatedAt}`,
    `seen: ${proposal.seen}`,
    `question: ${scalar((proposal.question ?? '').slice(0, 200))}`,
    ...(proposal.evidence ? [`evidence: ${scalar(proposal.evidence)}`] : []),
    '---',
    '',
    body,
  ].join('\n');
  writeFileSync(file, md, 'utf-8');
}

function proposalBody(store: EvolveStateStore, id: string): string | null {
  const file = store.proposalFile(id);
  if (!file || !existsSync(file)) return null;
  try {
    return parseFrontMatter(readFileSync(file, 'utf-8')).body;
  } catch {
    return null;
  }
}

function upsertProposal(ctx: PluginContext, dir: string, store: EvolveStateStore, input: UpsertInput): ProposalMeta | null {
  const tenantId = input.tenantId ?? 'default';
  const pending = loadProposals(dir, tenantId).filter((proposal) => proposal.status === 'pending');
  if (pending.length >= 12) return null;
  const dup = pending.find(
    (proposal) => proposal.name === input.name || (proposal.signals.length > 0 && proposal.signals.join() === input.signals.join()),
  );
  if (dup) {
    dup.seen++;
    dup.updatedAt = Date.now();
    writeProposal(dir, dup, proposalBody(store, dup.id) ?? input.body);
    ctx.bus.emit({
      type: 'evolve.proposal',
      data: { id: dup.id, name: dup.name, seen: dup.seen, updated: true, tenantId },
      ts: Date.now(),
    });
    return dup;
  }
  const proposal: ProposalMeta = {
    id: store.newId(),
    tenantId,
    name: input.name,
    description: input.description,
    reason: input.reason,
    signals: input.signals,
    status: 'pending',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    seen: 1,
    question: input.question.slice(0, 300),
    evidence: input.evidence,
  };
  writeProposal(dir, proposal, input.body);
  ctx.bus.emit({
    type: 'evolve.proposal',
    data: { id: proposal.id, name: proposal.name, seen: 1, updated: false, tenantId },
    ts: Date.now(),
  });
  return proposal;
}

function draftBody(proposal: { name: string; description: string; reason: string }, question: string): string {
  return [
    `# ${proposal.name}`,
    '',
    `> 由 maharness 在任务后自动起草（${proposal.reason}）。采纳前请核对内容。`,
    '',
    '## 何时使用',
    '',
    proposal.description || `用户提出与下列表述同类的需求时使用：「${question.slice(0, 120)}」`,
    '',
    '## 步骤',
    '',
    '1. 先复述目标与约束，确认与用户一致；',
    '2. 按下列固定做法执行（把失败点写成显式步骤，而不是靠临场回忆）：',
    '   - （把本次任务里被验证有效的操作序列写在这里，含具体命令/路径/参数）',
    '3. 完成后自检：逐条核对用户强调的要求是否全部满足。',
    '',
    '## 禁止事项',
    '',
    '- （把本次任务里踩过的坑、被用户纠正过的点写在这里）',
    '',
    '## 来源',
    '',
    `- 触发问题：${question.slice(0, 300)}`,
    `- 起草时间：${new Date().toLocaleString('zh-CN')}`,
    '',
  ].join('\n');
}
