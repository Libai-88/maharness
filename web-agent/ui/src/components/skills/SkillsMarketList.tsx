import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { matchesSkill } from './skills-utils';

interface MarketSkill {
  name: string;
  description: string;
}

interface Props {
  market: MarketSkill[];
  keyword: string;
  busy: string | null;
  onInstall: (name: string) => void;
}

function MarketRow({ skill, busy, onInstall }: { skill: MarketSkill; busy: string | null; onInstall: (name: string) => void }) {
  return (
    <li className="skills-market-row">
      <div className="skills-market-copy">
        <h3 className="skills-market-name">{skill.name}</h3>
        <p className="skills-market-desc">{skill.description}</p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="skills-install-btn"
        disabled={busy !== null}
        onClick={() => onInstall(skill.name)}
      >
        {busy === skill.name && <Spinner data-icon="inline-start" aria-hidden="true" />}安装
      </Button>
    </li>
  );
}

export default function SkillsMarketList({ market, keyword, busy, onInstall }: Props) {
  if (!market.length) return null;
  const filtered = market.filter((skill) => matchesSkill(skill, keyword));
  return (
    <section className="skills-market" data-market="local" aria-labelledby="skills-market-title">
      <div className="skills-section-head">
        <h2 id="skills-market-title" className="skills-section-title">
          技能市场
        </h2>
        <span className="skills-section-rule" aria-hidden="true" />
        <span className="skills-market-count">{market.length} 项可安装</span>
      </div>
      {filtered.length === 0 ? (
        <p className="skills-market-none">市场里没有匹配的技能。</p>
      ) : (
        <ul className="skills-market-sheet">
          {filtered.map((skill) => (
            <MarketRow key={skill.name} skill={skill} busy={busy} onInstall={onInstall} />
          ))}
        </ul>
      )}
    </section>
  );
}
