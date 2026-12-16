import { useEffect, useRef } from 'react';
import { fileStats, fileTypeLabel } from '../../files-view';
import { CodeBlock, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from '@/components/ui/code-block';
import { Textarea } from '@/components/ui/textarea';

type Preview = { path: string; text: string };

function EditorPaper({
  preview,
  draft,
  dirty,
  onDraftChange,
  onSave,
}: {
  preview: Preview;
  draft: string;
  dirty: boolean;
  onDraftChange: (value: string) => void;
  onSave: () => void;
}) {
  const editRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    editRef.current?.focus();
  }, []);
  const lines = fileStats(draft).lines;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border/70 bg-card shadow-[var(--shadow-2xs)]"
      data-testid="file-paper"
    >
      <div className="flex min-h-10 shrink-0 items-center gap-2 border-b border-border/50 bg-[var(--page-wash-gold)] px-4 py-2 text-[11px] text-muted-foreground">
        <span className="rounded-full border border-state-warning/35 bg-card px-2 py-0.5 text-[10px] font-medium text-foreground/80">
          编辑中
        </span>
        <span className="font-mono tracking-[0.12em]">{fileTypeLabel(preview.path)}</span>
        <span className="ml-auto tabular-nums">{lines} 行</span>
        {dirty && (
          <span className="flex shrink-0 items-center gap-1.5 font-medium text-foreground/80">
            <span className="size-1.5 rounded-full bg-state-warning" aria-hidden="true" />
            未保存
          </span>
        )}
      </div>
      <Textarea
        ref={editRef}
        aria-label={`编辑 ${preview.path}`}
        className="min-h-0 flex-1 resize-none rounded-none border-0 bg-transparent px-4 py-4 font-mono text-[13px] leading-6 shadow-none focus-visible:ring-0"
        value={draft}
        spellCheck={false}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === 's') {
            event.preventDefault();
            onSave();
          }
        }}
      />
    </div>
  );
}

function PreviewPaper({ preview }: { preview: Preview }) {
  const stats = fileStats(preview.text);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border/70 bg-card shadow-[var(--shadow-2xs)]"
      data-testid="file-paper"
    >
      <CodeBlock className="min-h-0 flex-1 rounded-none border-0 bg-transparent shadow-none dark:bg-transparent">
        <CodeBlockHeader className="min-h-10 shrink-0 items-center gap-2 border-b border-border/50 bg-[var(--page-wash-gold)] px-4 py-2">
          <CodeBlockTitle className="font-mono text-[11px] font-normal tracking-[0.12em] text-muted-foreground">
            {fileTypeLabel(preview.path)} · {stats.lines} 行
          </CodeBlockTitle>
          <div className="ml-auto flex shrink-0 items-center">
            <CodeBlockCopyButton value={preview.text} />
          </div>
        </CodeBlockHeader>
        <CodeBlockContent lineNumbers className="min-h-0 flex-1 px-4 py-3 text-[13px] leading-6 text-foreground/90">
          {preview.text}
        </CodeBlockContent>
      </CodeBlock>
    </div>
  );
}

export default function FilePaper({
  preview,
  editing,
  draft,
  dirty,
  onDraftChange,
  onSave,
}: {
  preview: Preview;
  editing: boolean;
  draft: string;
  dirty: boolean;
  onDraftChange: (value: string) => void;
  onSave: () => void;
}) {
  if (editing) {
    return <EditorPaper preview={preview} draft={draft} dirty={dirty} onDraftChange={onDraftChange} onSave={onSave} />;
  }
  return <PreviewPaper preview={preview} />;
}
