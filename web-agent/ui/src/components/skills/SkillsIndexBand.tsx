import { useEffect, useRef } from 'react';
import { Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { SkillInfo } from '../../types';
import SkillImportButton from '../SkillImportButton';
import { SOURCE_LABEL, SOURCE_ORDER } from './skills-utils';

interface Props {
  installedCount: number;
  usedCount: number;
  sourceCounts: Record<SkillInfo['source'], number>;
  query: string;
  keyword: string;
  matchedInstalled: number;
  matchedMarket: number;
  busy: boolean;
  onQueryChange: (value: string) => void;
  onImport: (path: string) => void;
}

function IndexLegend({ counts }: { counts: Record<SkillInfo['source'], number> }) {
  return (
    <ul className="skills-legend" aria-label="技能来源图例">
      {SOURCE_ORDER.map((source) => (
        <li key={source} data-source={source}>
          <span className="skills-spine" data-source={source} aria-hidden="true" />
          <span>
            {SOURCE_LABEL[source]} <b>{counts[source]}</b>
          </span>
        </li>
      ))}
    </ul>
  );
}

function IndexSummary({ installedCount, usedCount, sourceCounts }: Pick<Props, 'installedCount' | 'usedCount' | 'sourceCounts'>) {
  return (
    <div className="skills-index-summary">
      <p className="skills-eyebrow" aria-hidden="true">
        馆藏索引
      </p>
      <div className="skills-index-readout">
        <p className="skills-index-total">
          馆藏 <b>{installedCount}</b> 项
        </p>
        <span className="skills-index-divider" aria-hidden="true" />
        <p className="skills-index-used">
          已翻阅 <b>{usedCount}</b> 项
        </p>
      </div>
      <IndexLegend counts={sourceCounts} />
    </div>
  );
}

function SearchBox({ query, onQueryChange }: Pick<Props, 'query' | 'onQueryChange'>) {
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  return (
    <div className="skills-search">
      <Search className="skills-search-icon" aria-hidden="true" />
      <Input
        ref={searchRef}
        className="skills-search-input"
        aria-label="搜索技能"
        placeholder="搜索技能…"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && query) {
            event.preventDefault();
            onQueryChange('');
          }
        }}
      />
      {query ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="skills-search-clear"
          aria-label="清空搜索"
          title="清空搜索"
          onClick={() => onQueryChange('')}
        >
          <X aria-hidden="true" />
        </Button>
      ) : (
        <span className="skills-kbd" aria-hidden="true">
          /
        </span>
      )}
    </div>
  );
}

export default function SkillsIndexBand({
  installedCount,
  usedCount,
  sourceCounts,
  query,
  keyword,
  matchedInstalled,
  matchedMarket,
  busy,
  onQueryChange,
  onImport,
}: Props) {
  return (
    <section className="skills-index-band" aria-label="馆藏索引">
      <div className="skills-index-top">
        <IndexSummary installedCount={installedCount} usedCount={usedCount} sourceCounts={sourceCounts} />
        <SkillImportButton className="skills-import-btn" disabled={busy} onImport={onImport} />
      </div>
      <div className="skills-search-row">
        <SearchBox query={query} onQueryChange={onQueryChange} />
        {keyword && (
          <p className="skills-match" aria-live="polite">
            馆藏匹配 <b>{matchedInstalled}</b> 项 · 市场匹配 <b>{matchedMarket}</b> 项
          </p>
        )}
      </div>
    </section>
  );
}
