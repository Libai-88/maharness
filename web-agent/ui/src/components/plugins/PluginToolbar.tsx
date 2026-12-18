import type { KeyboardEvent, RefObject } from 'react';
import { Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface Props {
  query: string;
  keyword: string;
  matchedCount: number;
  searchRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (value: string) => void;
  onClear: () => void;
}

export default function PluginToolbar({ query, keyword, matchedCount, searchRef, onQueryChange, onClear }: Props) {
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && query) {
      event.preventDefault();
      onClear();
    }
  };

  return (
    <div className="plugins-toolbar">
      <div className="plugins-search">
        <Search className="plugins-search-icon" aria-hidden="true" />
        <Input
          ref={searchRef}
          className="plugins-search-input"
          aria-label="搜索插件"
          placeholder="搜索插件…"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        {query ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="plugins-search-clear"
            aria-label="清空搜索"
            title="清空搜索"
            onClick={onClear}
          >
            <X />
          </Button>
        ) : (
          <kbd className="plugins-kbd">/</kbd>
        )}
      </div>
      {keyword && (
        <p className="plugins-match" aria-live="polite">
          找到 <b>{matchedCount}</b> 件
        </p>
      )}
    </div>
  );
}
