import { useState } from 'react';
import { ArrowUpRight, Plus, Search, Trash2 } from 'lucide-react';
import { noteToTask, type Note } from '../../../../plugins/workbench/model';
import type { Localize } from './shared';
import { Choice, NoItems, useWorkbench } from './shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';

function NotesToolbar({
  query,
  setQuery,
  tag,
  setTag,
  tags,
  onNew,
}: {
  query: string;
  setQuery: (value: string) => void;
  tag: string;
  setTag: (value: string) => void;
  tags: string[];
  onNew: () => void;
}) {
  const { L } = useWorkbench();
  return (
    <div className="wb-notes-bar">
      <InputGroup className="wb-search-field wb-notes-search">
        <InputGroupAddon>
          <Search aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={L('搜索灵感', 'Search notes')}
          placeholder={L('搜索灵感…', 'Search notes…')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </InputGroup>
      <div className="wb-notes-tag">
        <Choice
          label={L('灵感标签', 'Note tags')}
          value={tag}
          onChange={setTag}
          options={[['all', L('全部标签', 'All tags')], ...tags.map((value) => [value, value] as [string, string])]}
        />
      </div>
      <Button className="wb-primary-action" onClick={onNew}>
        <Plus data-icon="inline-start" aria-hidden />
        {L('记录灵感', 'New note')}
      </Button>
    </div>
  );
}

function NoteCard({
  note,
  index,
  L,
  onOpen,
  onDelete,
  onConvert,
}: {
  note: Note;
  index: number;
  L: Localize;
  onOpen: () => void;
  onDelete: () => void;
  onConvert: () => void;
}) {
  const stamp = new Date(note.createdAt).toLocaleDateString();
  return (
    <article className="wb-note-card" data-tone={index % 3}>
      <header className="wb-note-head">
        <span className="wb-note-kind">{L('灵感', 'Note')}</span>
        <time className="wb-note-date">{stamp}</time>
        <Button variant="ghost" size="icon-xs" className="wb-note-del" aria-label={L('删除灵感', 'Delete note')} onClick={onDelete}>
          <Trash2 aria-hidden />
        </Button>
      </header>
      <Button variant="ghost" className="wb-note-text" onClick={onOpen}>
        {note.text}
      </Button>
      <footer className="wb-note-foot">
        {note.tags.map((value) => (
          <Badge key={value} variant="secondary" className="wb-hash-badge">
            #{value}
          </Badge>
        ))}
        <Button variant="outline" size="sm" className="wb-note-convert" onClick={onConvert}>
          <ArrowUpRight data-icon="inline-start" aria-hidden />
          {L('转为任务', 'Convert to task')}
        </Button>
      </footer>
    </article>
  );
}

export function Notes() {
  const { data, store, L, edit, remove } = useWorkbench();
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState('all');
  const tags = [...new Set(data.notes.flatMap((note) => note.tags))];
  const notes = data.notes
    .filter(
      (note) =>
        (tag === 'all' || note.tags.includes(tag)) && `${note.text} ${note.tags.join(' ')}`.toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) => b.createdAt - a.createdAt);
  return (
    <div className="wb-notes">
      <NotesToolbar query={query} setQuery={setQuery} tag={tag} setTag={setTag} tags={tags} onNew={() => edit({ kind: 'note' })} />
      <div className="wb-notes-index" aria-hidden>
        <span>{L('便签索引', 'NOTE INDEX')}</span>
        <span className="wb-mono">
          {notes.length}/{data.notes.length}
        </span>
      </div>
      {notes.length ? (
        <div className="wb-notes-wall">
          {notes.map((note, index) => (
            <NoteCard
              key={note.id}
              note={note}
              index={index}
              L={L}
              onOpen={() => edit({ kind: 'note', id: note.id })}
              onDelete={() => remove('note', [note.id])}
              onConvert={() => store.commit((draft) => noteToTask(draft, note))}
            />
          ))}
        </div>
      ) : (
        <div className="wb-panel wb-empty-panel">
          <NoItems />
        </div>
      )}
    </div>
  );
}
