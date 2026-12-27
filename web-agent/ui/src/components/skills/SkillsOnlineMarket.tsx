import { useCallback, useEffect, useRef, useState } from 'react';
import { Search, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { type MarketSkillItem, skillsMarketApi } from '../../skills-market-api';

interface Props {
  busy: string | null;
  onInstall: (id: string) => void;
  onPreview?: (id: string) => void;
}

interface MarketState {
  items: MarketSkillItem[];
  total: number;
  page: number;
  loading: boolean;
  error: string | null;
}

/** 在线市场：首屏加载第一页，提交搜索重新查，翻页追加；请求序号防止旧响应覆盖新结果。 */
function useOnlineMarket() {
  const [state, setState] = useState<MarketState>({ items: [], total: 0, page: 1, loading: true, error: null });
  const requestId = useRef(0);
  const load = useCallback(async (keyword: string, page: number) => {
    const current = ++requestId.current;
    setState((prev) => ({ ...prev, loading: true }));
    try {
      const result = await skillsMarketApi.search(keyword, page);
      if (current !== requestId.current) return;
      const items = Array.isArray(result?.items) ? result.items : [];
      const total = typeof result?.total === 'number' ? result.total : items.length;
      setState((prev) => ({
        items: page === 1 ? items : [...prev.items, ...items],
        total,
        page,
        loading: false,
        error: null,
      }));
    } catch (err) {
      if (current !== requestId.current) return;
      setState((prev) => ({ ...prev, loading: false, error: err instanceof Error ? err.message : String(err) }));
    }
  }, []);
  useEffect(() => {
    void load('', 1);
    return () => {
      requestId.current++;
    };
  }, [load]);
  return { ...state, load };
}

function MarketRow({ skill, busy, onInstall, onPreview }: { skill: MarketSkillItem; busy: string | null } & Omit<Props, 'busy'>) {
  return (
    <li className="skills-market-row">
      <div className="skills-market-copy">
        <h3 className="skills-market-name">{skill.name}</h3>
        <p className="skills-market-desc">{skill.description || skill.id}</p>
      </div>
      <div className="flex items-center gap-2">
        {onPreview ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy !== null}
            aria-label={`安全预检 ${skill.name}`}
            onClick={() => onPreview(skill.id)}
          >
            {busy === `preview:${skill.id}` ? <Spinner data-icon="inline-start" /> : <ShieldCheck className="size-3.5" />}
            安全预检
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="skills-install-btn"
          disabled={busy !== null}
          onClick={() => onInstall(skill.id)}
        >
          {busy === `market:${skill.id}` && <Spinner data-icon="inline-start" aria-hidden="true" />}安装
        </Button>
      </div>
    </li>
  );
}

export default function SkillsOnlineMarket({ busy, onInstall, onPreview }: Props) {
  const [query, setQuery] = useState('');
  const { items, total, page, loading, error, load } = useOnlineMarket();
  return (
    <section className="skills-market" data-market="online" aria-labelledby="skills-online-title">
      <div className="skills-section-head">
        <h2 id="skills-online-title" className="skills-section-title">
          在线技能市场
        </h2>
        <span className="skills-section-rule" aria-hidden="true" />
        <span className="skills-market-count">{total > 0 ? `ModelScope 技能中心 · ${total} 项` : 'ModelScope 技能中心'}</span>
      </div>
      <form
        className="skills-online-search"
        onSubmit={(event) => {
          event.preventDefault();
          void load(query, 1);
        }}
      >
        <div className="skills-search">
          <Search className="skills-search-icon" aria-hidden="true" />
          <Input
            className="skills-search-input"
            aria-label="搜索在线技能"
            placeholder="搜索在线技能（如：代码审查、PDF、Excel）…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Button type="submit" variant="outline" size="sm" disabled={loading}>
          搜索
        </Button>
      </form>
      {error && <p className="skills-market-none">{error}</p>}
      {!error && loading && items.length === 0 && <p className="skills-market-none">正在加载在线技能…</p>}
      {!error && !loading && items.length === 0 && <p className="skills-market-none">没有匹配的在线技能。</p>}
      {items.length > 0 && (
        <ul className="skills-market-sheet">
          {items.map((skill) => (
            <MarketRow key={skill.id} skill={skill} busy={busy} onInstall={onInstall} onPreview={onPreview} />
          ))}
        </ul>
      )}
      {items.length > 0 && items.length < total && (
        <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => void load(query, page + 1)}>
          {loading ? '加载中…' : '加载更多'}
        </Button>
      )}
    </section>
  );
}
