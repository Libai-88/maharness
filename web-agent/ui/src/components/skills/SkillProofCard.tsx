import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { SkillProposal } from '../../types';
import { proposalSignals } from './skills-utils';

interface CardProps {
  proposal: SkillProposal;
  busy: string | null;
  onDecide: (proposal: SkillProposal, action: 'accept' | 'reject') => void;
}

interface SectionProps {
  proposals: SkillProposal[];
  busy: string | null;
  onDecide: (proposal: SkillProposal, action: 'accept' | 'reject') => void;
}

function ProofSignals({ signals }: { signals: string[] }) {
  if (!signals.length) return null;
  return (
    <p className="skills-proof-signals">
      {signals.map((signal) => (
        <span className="skills-proof-signal" key={signal}>
          {signal}
        </span>
      ))}
    </p>
  );
}

function ProofEvidence({ evidence }: { evidence?: string }) {
  if (!evidence) return null;
  return (
    <details className="skills-proof-evidence">
      <summary>查看校样依据</summary>
      <pre>{evidence}</pre>
    </details>
  );
}

function ProofBody({ proposal }: { proposal: SkillProposal }) {
  return (
    <>
      <div className="skills-proof-head">
        <h3 className="skills-proof-name">{proposal.name}</h3>
        {proposal.seen > 1 && <span className="skills-proof-seen">第 {proposal.seen} 次</span>}
      </div>
      <ProofSignals signals={proposalSignals(proposal)} />
      <p className="skills-proof-desc">{proposal.description}</p>
      <p className="skills-proof-reason">
        {proposal.reason}
        {proposal.question ? ` · 触发：${proposal.question.slice(0, 60)}` : ''}
      </p>
      <ProofEvidence evidence={proposal.evidence} />
    </>
  );
}

function ProofActions({ proposal, busy, onDecide }: CardProps) {
  return (
    <div className="skills-proof-foot">
      <Button type="button" size="sm" className="skills-accept-btn" disabled={busy !== null} onClick={() => onDecide(proposal, 'accept')}>
        {busy === proposal.id && <Spinner data-icon="inline-start" aria-hidden="true" />}采纳
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="skills-reject-btn"
        disabled={busy !== null}
        onClick={() => onDecide(proposal, 'reject')}
      >
        忽略
      </Button>
    </div>
  );
}

function ProofCard({ proposal, busy, onDecide }: CardProps) {
  return (
    <article className="skills-proof">
      <ProofBody proposal={proposal} />
      <ProofActions proposal={proposal} busy={busy} onDecide={onDecide} />
    </article>
  );
}

export default function SkillProofSection({ proposals, busy, onDecide }: SectionProps) {
  if (!proposals.length) return null;
  return (
    <section className="skills-proof-section" aria-label="待确认的技能提案">
      <div className="skills-section-head">
        <h2 className="skills-section-title">待确认的技能提案 · {proposals.length}</h2>
        <span className="skills-section-rule" aria-hidden="true" />
        <span className="skills-section-note">确认后才会收进馆藏</span>
      </div>
      <ul className="skills-proof-list">
        {proposals.map((proposal) => (
          <li key={proposal.id}>
            <ProofCard proposal={proposal} busy={busy} onDecide={onDecide} />
          </li>
        ))}
      </ul>
    </section>
  );
}
