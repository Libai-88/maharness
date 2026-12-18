import { Button } from '@/components/ui/button';
import type { SkillInfo, SkillUsageRow } from '../../types';
import { usageSummary } from './skills-utils';

interface Props {
  skill: SkillInfo;
  usage?: SkillUsageRow;
  busy: boolean;
  onOpen: (skill: SkillInfo) => void;
  onUninstall: (skill: SkillInfo) => void;
}

export default function SkillCard({ skill, usage, busy, onOpen, onUninstall }: Props) {
  const used = usageSummary(usage);
  return (
    <article className="skills-card" data-source={skill.source}>
      <div className="skills-card-main">
        <div className="skills-card-head">
          <h3 className="skills-card-name">
            <button type="button" className="skills-card-title" aria-haspopup="dialog" onClick={() => onOpen(skill)}>
              {skill.name}
            </button>
          </h3>
          {skill.version && <span className="skills-version">v{skill.version}</span>}
        </div>
        {skill.shadowed?.length ? <p className="skills-shadowed">覆盖 {skill.shadowed.join(' / ')}</p> : null}
        <p className="skills-card-desc" title={skill.description}>
          {skill.description}
        </p>
      </div>
      <div className="skills-card-foot">
        <p className="skills-card-usage">{used ?? '尚未翻阅'}</p>
        {skill.source === 'user' && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="skills-uninstall-btn"
            disabled={busy}
            onClick={() => onUninstall(skill)}
          >
            卸载
          </Button>
        )}
      </div>
    </article>
  );
}
