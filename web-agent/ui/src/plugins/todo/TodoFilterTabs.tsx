import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { FILTERS, type TodoFilter } from './todo-utils';

export default function TodoFilterTabs({
  filter,
  counts,
  loaded,
  onChange,
}: {
  filter: TodoFilter;
  counts: Record<TodoFilter, number>;
  loaded: boolean;
  onChange: (filter: TodoFilter) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      value={filter}
      onValueChange={(value) => {
        if (value) onChange(value as TodoFilter);
      }}
      className="todo-tabs"
    >
      {FILTERS.map(([value, label]) => (
        <ToggleGroupItem key={value} value={value} className="todo-tab">
          <span className="todo-tab-label">{label}</span>
          <span className="todo-tab-count" aria-hidden="true">
            {loaded ? counts[value] : '—'}
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
