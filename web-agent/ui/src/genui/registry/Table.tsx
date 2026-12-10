import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Table as UITable, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from 'cn';
import { bool, num, strings, text } from './props';
import type { GenUiComponent } from './types';

function tableWidths(value: unknown, columns: number): number[] {
  const raw = Array.isArray(value) ? value : [];
  return Array.from({ length: columns }, (_, index) => {
    const width = Math.round(num(raw[index], 0));
    return width > 0 ? Math.max(4, Math.min(40, width)) : 0;
  });
}

function useColumnWidths(widths: unknown, count: number) {
  const configuredWidths = tableWidths(widths, count);
  const [columnWidths, setColumnWidths] = useState(configuredWidths);
  const drag = useRef<{ pointerId: number; startWidth: number; startX: number } | null>(null);
  const resizable = configuredWidths.some(Boolean);
  const setColumnWidth = (index: number, nextWidth: number) => {
    const width = Math.max(4, Math.min(40, Math.round(nextWidth)));
    setColumnWidths((current) => current.map((value, position) => (position === index ? width : value)));
  };
  const startResize = (event: PointerEvent<HTMLHRElement>, index: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, startWidth: columnWidths[index] || 10, startX: event.clientX };
  };
  const resize = (event: PointerEvent<HTMLHRElement>, index: number) => {
    const active = drag.current;
    if (active?.pointerId === event.pointerId) setColumnWidth(index, active.startWidth + (event.clientX - active.startX) / 16);
  };
  const stopResize = (event: PointerEvent<HTMLHRElement>) => {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  };
  const nudgeWidth = (event: KeyboardEvent<HTMLHRElement>, index: number) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setColumnWidth(index, (columnWidths[index] || 10) + (event.key === 'ArrowRight' ? 1 : -1));
  };
  return { columnWidths, resizable, startResize, resize, stopResize, nudgeWidth };
}

type Sort = { column: number; direction: 'asc' | 'desc' };
type Row = { cells: unknown[]; index: number };

function ColumnResize({ column, index, sizing }: { column: string; index: number; sizing: ReturnType<typeof useColumnWidths> }) {
  return (
    <hr
      aria-label={`调整「${column}」列宽`}
      aria-orientation="vertical"
      aria-valuenow={sizing.columnWidths[index] || 10}
      aria-valuemin={4}
      aria-valuemax={40}
      tabIndex={0}
      onPointerDown={(event) => sizing.startResize(event, index)}
      onPointerMove={(event) => sizing.resize(event, index)}
      onLostPointerCapture={sizing.stopResize}
      onKeyDown={(event) => sizing.nudgeWidth(event, index)}
      className="absolute inset-y-1 right-0 w-1 touch-none cursor-col-resize rounded-full border-0 bg-border/70 hover:bg-[var(--brand-moss)]/70 focus-visible:bg-[var(--brand-moss)]/70 focus-visible:outline-none"
    />
  );
}

function ColumnHeaders({
  columns,
  selectable,
  sortable,
  sort,
  toggleSort,
  sizing,
}: {
  columns: string[];
  selectable: boolean;
  sortable: boolean;
  sort: Sort | null;
  toggleSort: (column: number) => void;
  sizing: ReturnType<typeof useColumnWidths>;
}) {
  return (
    <TableHeader>
      <TableRow>
        {selectable ? (
          <TableHead className="w-9 px-3">
            <span className="sr-only">选择</span>
          </TableHead>
        ) : null}
        {columns.map((column, index) => (
          <TableHead
            // biome-ignore lint/suspicious/noArrayIndexKey: The schema identifies columns by position and allows repeated labels.
            key={`${column}-${index}`}
            aria-sort={sort?.column === index ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}
            className="relative h-9 bg-muted/35 px-3 pr-2 text-[11px]"
          >
            {sortable ? (
              <button
                type="button"
                onClick={() => toggleSort(index)}
                className="inline-flex items-center gap-1 text-left hover:text-foreground focus-visible:ring-2 focus-visible:ring-[var(--brand-moss)]/25 focus-visible:outline-none"
              >
                {column}
                <span aria-hidden="true" className="text-[9px] text-muted-foreground">
                  {sort?.column === index ? (sort.direction === 'asc' ? '▲' : '▼') : '↕'}
                </span>
              </button>
            ) : (
              column
            )}
            {sizing.resizable && index < columns.length - 1 ? <ColumnResize column={column} index={index} sizing={sizing} /> : null}
          </TableHead>
        ))}
      </TableRow>
    </TableHeader>
  );
}

function DataRows({
  rows,
  columnCount,
  highlight,
  selectable,
  selected,
  toggleRow,
}: {
  rows: Row[];
  columnCount: number;
  highlight: number;
  selectable: boolean;
  selected: Set<number>;
  toggleRow: (index: number) => void;
}) {
  return (
    <TableBody>
      {rows.map(({ cells, index }) => (
        <TableRow
          key={index}
          data-selected={selected.has(index) || undefined}
          className={cn(
            index === highlight && 'bg-[color-mix(in_oklab,var(--brand-moss)_8%,transparent)]',
            selected.has(index) && 'bg-[color-mix(in_oklab,var(--brand-moss)_12%,transparent)]',
          )}
        >
          {selectable ? (
            <TableCell className="px-3 py-2">
              <input
                type="checkbox"
                checked={selected.has(index)}
                onChange={() => toggleRow(index)}
                aria-label={`选择第 ${index + 1} 行`}
                className="size-3.5 accent-[var(--brand-moss)]"
              />
            </TableCell>
          ) : null}
          {cells.map((cell, cellIndex) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: Cell positions correspond to fixed columns within the row.
            <TableCell key={cellIndex} className="max-w-[22rem] px-3 py-2 text-[13px] whitespace-normal">
              {text(cell, '—')}
            </TableCell>
          ))}
        </TableRow>
      ))}
      {rows.length === 0 ? (
        <TableRow>
          <TableCell colSpan={columnCount + (selectable ? 1 : 0)} className="px-3 py-4 text-center text-xs text-muted-foreground">
            没有匹配的行
          </TableCell>
        </TableRow>
      ) : null}
    </TableBody>
  );
}

function useTableRows(rows: unknown[]) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const indexed = useMemo(() => rows.map((row, index) => ({ cells: Array.isArray(row) ? row : [], index })), [rows]);
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const filtered = needle
      ? indexed.filter(({ cells }) => cells.some((cell) => text(cell).toLocaleLowerCase().includes(needle)))
      : indexed;
    if (!sort) return filtered;
    return [...filtered].sort((left, right) => {
      const a = text(left.cells[sort.column], '');
      const b = text(right.cells[sort.column], '');
      const result = a.localeCompare(b, 'zh-CN', { numeric: true });
      return sort.direction === 'asc' ? result : -result;
    });
  }, [indexed, query, sort]);
  const toggleSort = (column: number) => {
    setSort((current) => {
      if (current?.column !== column) return { column, direction: 'asc' };
      return { column, direction: current.direction === 'asc' ? 'desc' : 'asc' };
    });
  };
  const toggleRow = (index: number) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };
  return { query, setQuery, sort, selected, visible, toggleSort, toggleRow };
}

function ColumnWidths({ columns, widths, selectable }: { columns: string[]; widths: number[]; selectable: boolean }) {
  return (
    <colgroup>
      {selectable ? <col className="w-9" /> : null}
      {columns.map((column, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: The schema identifies columns by position and allows repeated labels.
        <col key={`${column}-${index}`} style={widths[index] ? { width: `${widths[index]}rem` } : undefined} />
      ))}
    </colgroup>
  );
}

export const Table: GenUiComponent = ({ props }) => {
  const columns = strings(props.columns);
  const rows = Array.isArray(props.rows) ? props.rows : [];
  const highlight = Math.round(num(props.highlight, -1));
  const caption = text(props.caption);
  const sortable = bool(props.sortable);
  const filterable = bool(props.filterable);
  const selectable = bool(props.selectable);
  const sizing = useColumnWidths(props.widths, columns.length);
  const fixed = sizing.columnWidths.some(Boolean);
  const { query, setQuery, sort, selected, visible, toggleSort, toggleRow } = useTableRows(rows);
  if (columns.length === 0) return <div className="text-sm text-muted-foreground">表格缺少列定义</div>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {filterable ? (
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="筛选表格"
          placeholder="筛选表格…"
          className="h-8 w-full rounded-lg border border-border/70 bg-background/60 px-2.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-[var(--brand-moss)]/60 focus-visible:ring-2 focus-visible:ring-[var(--brand-moss)]/15"
        />
      ) : null}
      <div className="min-w-0 rounded-xl border border-border/70">
        <UITable className={cn('min-w-[30rem]', fixed && 'table-fixed')}>
          {fixed ? <ColumnWidths columns={columns} widths={sizing.columnWidths} selectable={selectable} /> : null}
          {caption ? <caption className="px-3 pt-3 text-left text-xs text-muted-foreground">{caption}</caption> : null}
          <ColumnHeaders
            columns={columns}
            selectable={selectable}
            sortable={sortable}
            sort={sort}
            toggleSort={toggleSort}
            sizing={sizing}
          />
          <DataRows
            rows={visible}
            columnCount={columns.length}
            highlight={highlight}
            selectable={selectable}
            selected={selected}
            toggleRow={toggleRow}
          />
        </UITable>
      </div>
      {selectable && selected.size > 0 ? (
        <div role="status" className="text-[11px] text-muted-foreground">
          已选 {selected.size} 行
        </div>
      ) : null}
    </div>
  );
};
