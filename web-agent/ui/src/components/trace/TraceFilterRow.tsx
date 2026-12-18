import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TYPE_META } from './trace-format';

interface Props {
  value: string;
  visibleCount: number;
  totalCount: number;
  onChange: (value: string) => void;
}

/** ③ 筛选索引行：`Select` 长成一条索引行，右边是命中计数 `3 / 9` */
export default function TraceFilterRow({ value, visibleCount, totalCount, onChange }: Props) {
  const filtered = value !== 'all';
  return (
    <div className="rt-filter" data-filtered={filtered ? 'true' : 'false'}>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label="步骤类型筛选" className="rt-select">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="all">全部步骤</SelectItem>
            {Object.entries(TYPE_META).map(([key, meta]) => (
              <SelectItem key={key} value={key}>
                {meta.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      <span className="rt-filter-count">{filtered ? `${visibleCount} / ${totalCount}` : `${totalCount} 步`}</span>
    </div>
  );
}
