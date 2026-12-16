import { FileText } from 'lucide-react';
import { relativeRunTime, shortArtifactName } from '../../workbench';
import type { RunArtifact } from '../../run-api';
import type { WorkbenchNote, WorkbenchProject } from '../../workbench-api';
import { Button } from '../ui/button';
import WorkbenchProjectsCard from '../WorkbenchProjectsCard';

interface Props {
  projects: WorkbenchProject[];
  artifacts: RunArtifact[];
  notes: WorkbenchNote[];
  onOpenWorkbench?: () => void;
  onDownload: (artifact: RunArtifact) => void;
}

function ArtifactShelf({ artifacts, onDownload }: Pick<Props, 'artifacts' | 'onDownload'>) {
  return (
    <section data-testid="workbench-artifacts" className="rounded-[20px] border border-border/60 bg-muted/30 px-5 py-4">
      <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">最近产物</p>
      <p className="mt-1 text-xs text-muted-foreground">生成的文件，点一下就能带走。</p>
      {artifacts.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">还没有生成文件。</p>
      ) : (
        <ul className="mt-2 flex flex-col">
          {artifacts.slice(0, 4).map((artifact) => (
            <li
              key={artifact.id}
              className="group/file flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors duration-[var(--motion-fast)] hover:bg-card"
            >
              <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-sm" title={artifact.label}>
                {shortArtifactName(artifact.label)}
              </span>
              <span className="hidden shrink-0 text-[10px] tabular-nums text-muted-foreground sm:inline">
                {relativeRunTime(artifact.createdAt)}
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="h-6 shrink-0 px-2 text-[11px] text-muted-foreground opacity-100 transition-opacity duration-[var(--motion-fast)] md:pointer-events-none md:opacity-0 md:group-focus-within/file:pointer-events-auto md:group-focus-within/file:opacity-100 md:group-hover/file:pointer-events-auto md:group-hover/file:opacity-100"
                onClick={() => onDownload(artifact)}
                aria-label={`下载 ${shortArtifactName(artifact.label)}`}
              >
                下载
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function NotesShelf({ notes, onOpenWorkbench }: Pick<Props, 'notes' | 'onOpenWorkbench'>) {
  return (
    <section data-testid="workbench-notes" className="rounded-[20px] border border-border/70 bg-[var(--page-wash-gold)] px-5 py-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">笔记</p>
          <p className="mt-1 text-xs text-muted-foreground">最近记下的想法与资料。</p>
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={onOpenWorkbench}
          disabled={!onOpenWorkbench}
          aria-label="管理项目与笔记"
          className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
        >
          管理
        </Button>
      </div>
      <div className="mt-3 flex flex-col gap-2">
        {notes.slice(0, 3).map((note) => (
          <article key={note.id} className="rounded-r-md border-l-2 border-state-landed/70 bg-card/75 px-3 py-2">
            <p className="line-clamp-2 text-sm leading-relaxed">{note.text || '未命名笔记'}</p>
            {note.tags.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {note.tags.slice(0, 3).map((tag) => (
                  <span key={tag} className="text-[10px] text-muted-foreground">
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </article>
        ))}
        {!notes.length && <p className="text-sm text-muted-foreground">暂无笔记，可在完整工作台中记录。</p>}
      </div>
    </section>
  );
}

export default function DeskCollections({ projects, artifacts, notes, onOpenWorkbench, onDownload }: Props) {
  return (
    <div className="grid gap-4 lg:grid-cols-[1.15fr_1fr_1fr]">
      <WorkbenchProjectsCard projects={projects} onOpenWorkbench={onOpenWorkbench} />
      <ArtifactShelf artifacts={artifacts} onDownload={onDownload} />
      <NotesShelf notes={notes} onOpenWorkbench={onOpenWorkbench} />
    </div>
  );
}
