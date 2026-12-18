import { RefreshCw } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { LockSkill, LockValidation } from '../../types';
import { bindingMeta, matchesSkill } from './skills-utils';

interface Props {
  lockFile: string | null;
  lock: LockSkill[];
  lockValidation: LockValidation | null;
  keyword: string;
  busy: string | null;
  onSync: () => void;
}

interface HeadProps {
  lockFile: string | null;
  total: number;
  missingCount: number;
  installedCount: number;
  percent: number;
  disabled: boolean;
  syncing: boolean;
  onSync: () => void;
}

function BindingHead({ lockFile, total, missingCount, installedCount, percent, disabled, syncing, onSync }: HeadProps) {
  return (
    <div className="skills-binding-head">
      <div className="skills-binding-heading">
        <h2 id="skills-binding-title" className="skills-section-title">
          锁文件 · 待安装 {missingCount}/{total}
        </h2>
        {lockFile && <p className="skills-binding-file">{lockFile}</p>}
        <div className="skills-binding-meter" aria-hidden="true">
          <span className="skills-binding-meter-fill" style={{ width: `${percent}%` }} />
        </div>
        <p className="skills-binding-progress">
          已装 {installedCount} / {total}
        </p>
      </div>
      <Button type="button" variant="outline" size="sm" className="skills-sync-btn" disabled={disabled} onClick={onSync}>
        {syncing ? <Spinner data-icon="inline-start" aria-hidden="true" /> : <RefreshCw data-icon="inline-start" aria-hidden="true" />}
        同步安装
      </Button>
    </div>
  );
}

function BindingRow({ skill }: { skill: LockSkill }) {
  return (
    <li className="skills-binding-row">
      <div className="skills-binding-line">
        <h3 className="skills-binding-name">{skill.name}</h3>
        <span className="skills-binding-dots" aria-hidden="true" />
        <span className="skills-binding-source">{skill.source}</span>
        <span className="skills-binding-pending">未安装</span>
      </div>
      <p className="skills-binding-meta" title={skill.skillPath}>
        {bindingMeta(skill)}
      </p>
    </li>
  );
}

export default function SkillsBindingList({ lockFile, lock, lockValidation, keyword, busy, onSync }: Props) {
  if (!lock.length) return null;
  const missing = lock.filter((skill) => !skill.installed);
  const installedCount = lock.length - missing.length;
  const matching = missing.filter((skill) => matchesSkill(skill, keyword));
  const visible = matching.slice(0, 12);
  const rest = matching.length - visible.length;
  const percent = Math.round((installedCount / lock.length) * 100);
  const invalid = lockValidation !== null && !lockValidation.ok;
  return (
    <section className="skills-binding" aria-labelledby="skills-binding-title">
      <BindingHead
        lockFile={lockFile}
        total={lock.length}
        missingCount={missing.length}
        installedCount={installedCount}
        percent={percent}
        disabled={busy !== null || invalid}
        syncing={busy === 'sync'}
        onSync={onSync}
      />
      {lockValidation && !lockValidation.ok && (
        <Alert variant="destructive" className="skills-alert skills-alert--danger skills-binding-alert">
          <AlertTitle>技能锁文件校验失败</AlertTitle>
          <AlertDescription>{lockValidation.errors.join('；')}</AlertDescription>
        </Alert>
      )}
      {lockValidation && lockValidation.warnings.length > 0 && (
        <p className="skills-binding-warnings">提示：{lockValidation.warnings.join('；')}</p>
      )}
      {visible.length > 0 && (
        <ul className="skills-binding-list">
          {visible.map((skill) => (
            <BindingRow key={skill.name} skill={skill} />
          ))}
        </ul>
      )}
      {visible.length === 0 && missing.length > 0 && <p className="skills-binding-empty">清单中的待装项与当前搜索不匹配。</p>}
      {rest > 0 && (
        <p className="skills-binding-more">
          已显示 {visible.length} 项，另有 {rest} 项
        </p>
      )}
    </section>
  );
}
