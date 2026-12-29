import type { DocumentBlock, DocumentComment, DocumentNote } from '../../material-api';

function safeExternalHref(href: string): string | null {
  const trimmed = href.trim();
  return /^https?:\/\//i.test(trimmed) || /^mailto:[^\s@]+@[^\s@]+$/i.test(trimmed) ? trimmed : null;
}

function NotesList({ notes }: { notes: DocumentNote[] }) {
  if (!notes.length) return null;
  return (
    <div className="mat-notes flex flex-col gap-1.5">
      {notes.map((note) => (
        <div key={`${note.kind}-${note.id}`} className="mat-note-item flex flex-wrap items-baseline gap-2 text-xs leading-relaxed">
          <span className="mat-chip rounded px-1.5 py-0.5 text-[10px]">{note.kind === 'footnote' ? '脚注' : '尾注'}</span>
          <span className="min-w-0 flex-1">{note.text}</span>
        </div>
      ))}
    </div>
  );
}

function CommentCard({ comment, reply = false }: { comment: DocumentComment; reply?: boolean }) {
  return (
    <div className={reply ? 'mat-comment mat-comment-reply ml-4 mt-1.5 border-l pl-3' : 'mat-comment mt-1.5 first:mt-0'}>
      <div className="mat-comment-meta flex flex-wrap items-center gap-2 text-[11px]">
        <strong className="font-medium">{comment.author || '匿名批注人'}</strong>
        {reply && <span>回复 #{comment.parentId}</span>}
        {comment.date && <time dateTime={comment.date}>{comment.date.slice(0, 10)}</time>}
      </div>
      <p className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-relaxed">{comment.text}</p>
    </div>
  );
}

function CommentsList({ comments }: { comments: DocumentComment[] }) {
  if (!comments.length) return null;
  const roots = comments.filter((c) => !c.parentId || !comments.some((p) => p.id === c.parentId));
  const childrenOf = (id: string) => comments.filter((c) => c.parentId === id);
  return (
    <section className="mat-comments rounded-md border p-2.5" aria-label="段落批注">
      <p className="mat-comment-heading text-[11px] font-medium">批注（{comments.length}）</p>
      {roots.map((root) => (
        <div key={root.id}>
          <CommentCard comment={root} />
          {childrenOf(root.id).map((child) => (
            <CommentCard key={child.id} comment={child} reply />
          ))}
        </div>
      ))}
    </section>
  );
}

/** 段落附加信息：演讲者备注标识、安全外链、脚注/尾注与批注线程 */
export function BlockExtras({ block }: { block: DocumentBlock }) {
  const links = (block.links ?? []).map((link) => ({ ...link, safe: safeExternalHref(link.href) })).filter((l) => l.safe);
  const hasAny = block.speakerNotes || links.length || block.notes?.length || block.comments?.length;
  if (!hasAny) return null;
  return (
    <div className="mat-extras flex flex-col gap-2">
      {block.speakerNotes && <span className="mat-chip w-fit rounded px-1.5 py-0.5 text-[10px]">演讲者备注 · 只读</span>}
      {links.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="mat-faint-text">原文链接：</span>
          {links.map((link) => (
            <a
              key={`${link.safe}-${link.text}`}
              href={link.safe ?? undefined}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="underline underline-offset-2"
            >
              {link.text || link.safe}
            </a>
          ))}
        </div>
      )}
      {block.notes && <NotesList notes={block.notes} />}
      {block.comments && <CommentsList comments={block.comments} />}
    </div>
  );
}

/** 整篇未锚定到当前段落（如锚点被删除或不在当前分页窗口）的批注汇总 */
export function OrphanComments({ comments }: { comments: DocumentComment[] }) {
  if (!comments?.length) return null;
  return (
    <section className="mat-orphan-comments mt-3 rounded-md border p-3" aria-label="未定位批注">
      <p className="mat-comment-heading text-xs font-medium">未定位到正文的批注（{comments.length}）</p>
      {comments.map((item) => (
        <CommentCard key={item.id} comment={item} />
      ))}
    </section>
  );
}
