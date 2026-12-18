import { useState } from 'react';
import type { Material } from '../../material-api';
import ItemCard from './ItemCard';
import TodoDialogs from './TodoDialogs';
import TodoSheet from './TodoSheet';
import { patchItem, useItemEditor, useItemNames, useLegacyCards, useQuickAdd } from './use-personal-items';
import { useItemsData, useItemsMutation } from './use-items';
import { activeAttempt, type TodoFilter } from './todo-utils';
import type { Row } from './types';
import './todo-theme.css';

interface CardContext {
  projects: { id: string; name: string }[];
  busy: boolean;
  execute: (item: Row, newAttempt?: boolean) => Promise<void>;
  setDetail: (id: string | undefined) => void;
  setEditing: (item: Row | undefined) => void;
  onPatch: (item: Row, change: Record<string, unknown>) => void;
}

function renderItemCard(item: Row, ctx: CardContext) {
  const attempt = activeAttempt(item);
  return (
    <ItemCard
      key={item.id}
      item={item}
      projects={ctx.projects}
      busy={ctx.busy}
      activeRun={attempt?.run}
      onOpen={() => ctx.setDetail(item.id)}
      onEdit={() => ctx.setEditing(structuredClone(item))}
      onExecute={() => void ctx.execute(item)}
      onPatch={(change) => ctx.onPatch(item, change)}
    />
  );
}

export default function PersonalItemsView({ overview = false }: { overview?: boolean }) {
  const { items, projects, error, loaded, load } = useItemsData();
  const { busy, setBusy, mutate } = useItemsMutation(load);
  const [filter, setFilter] = useState<TodoFilter>('open');
  const { quick, setQuick, add } = useQuickAdd(mutate);
  const editor = useItemEditor(mutate, setBusy);
  const [detail, setDetail] = useState<string | undefined>(() => new URLSearchParams(location.search).get('item') ?? undefined);
  const [viewing, setViewing] = useState<Material>();
  const { legacy, setLegacy, openHistory } = useLegacyCards();
  const names = useItemNames(editor.editing, detail, items);
  const selected = items.find((item) => item.id === detail);
  const cardContext: CardContext = {
    projects,
    busy,
    execute: editor.execute,
    setDetail,
    setEditing: editor.setEditing,
    onPatch: (item, change) => void mutate(() => patchItem(item, change)),
  };
  const renderCard = (item: Row) => renderItemCard(item, cardContext);
  return (
    <main className="todo-hub todo-canvas">
      <TodoSheet
        overview={overview}
        items={items}
        loaded={loaded}
        error={error}
        busy={busy}
        filter={filter}
        setFilter={setFilter}
        quick={quick}
        setQuick={setQuick}
        add={add}
        renderCard={renderCard}
        onView={setViewing}
        onRefresh={() => void load()}
        onHistory={openHistory}
      />
      <TodoDialogs
        editor={editor}
        projects={projects}
        names={names}
        busy={busy}
        mutate={mutate}
        selected={selected}
        onView={setViewing}
        onCloseDetail={() => setDetail(undefined)}
        legacy={legacy}
        setLegacy={setLegacy}
        viewing={viewing}
        setViewing={setViewing}
      />
    </main>
  );
}
