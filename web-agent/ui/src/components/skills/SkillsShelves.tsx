import type { SkillInfo, SkillUsageRow } from '../../types';
import SkillCard from './SkillCard';
import { matchesSkill, SOURCE_LABEL, SOURCE_ORDER } from './skills-utils';

interface ShelfProps {
  source: SkillInfo['source'];
  skills: SkillInfo[];
  usage: Record<string, SkillUsageRow>;
  busy: string | null;
  onOpen: (skill: SkillInfo) => void;
  onUninstall: (skill: SkillInfo) => void;
}

interface Props {
  installed: SkillInfo[];
  keyword: string;
  usage: Record<string, SkillUsageRow>;
  busy: string | null;
  onOpen: (skill: SkillInfo) => void;
  onUninstall: (skill: SkillInfo) => void;
}

function ShelfSection({ source, skills, usage, busy, onOpen, onUninstall }: ShelfProps) {
  const headingId = `skills-shelf-${source}`;
  return (
    <section className="skills-shelf" data-source={source} aria-labelledby={headingId}>
      <div className="skills-section-head">
        <h2 id={headingId} className="skills-section-title">
          <span className="skills-spine" data-source={source} aria-hidden="true" />
          已安装 · {SOURCE_LABEL[source]} · {skills.length}
        </h2>
        <span className="skills-section-rule" aria-hidden="true" />
      </div>
      <ul className="skills-cards">
        {skills.map((skill) => (
          <li key={`${source}-${skill.name}`}>
            <SkillCard skill={skill} usage={usage[skill.name]} busy={busy !== null} onOpen={onOpen} onUninstall={onUninstall} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function SkillsShelves({ installed, keyword, usage, busy, onOpen, onUninstall }: Props) {
  return (
    <>
      {SOURCE_ORDER.map((source) => {
        const skills = installed.filter((skill) => skill.source === source && matchesSkill(skill, keyword));
        if (!skills.length) return null;
        return (
          <ShelfSection key={source} source={source} skills={skills} usage={usage} busy={busy} onOpen={onOpen} onUninstall={onUninstall} />
        );
      })}
    </>
  );
}
