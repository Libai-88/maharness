import type { ReactNode } from 'react';
import { ClipboardCopy, Folder, FolderOpen, Maximize2, Minimize2, X } from 'lucide-react';
import { fileTypeLabel, pathSegments } from '../../files-view';
import { Button } from '@/components/ui/button';
import FileGlyph from './FileGlyph';

interface ToolbarProps {
  compact: boolean;
  path: string | null;
  editing: boolean;
  dirty: boolean;
  saving: boolean;
  hasMaterial: boolean;
  fullscreen: boolean;
  onOpenExplorer: () => void;
  onOpenLocation: () => void;
  onToggleFullscreen: () => void;
  onCopyPath: () => void;
  onClose: () => void;
  onAsk: () => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSave: () => void;
}

function FileIdentity({ path }: { path: string }) {
  const segments = pathSegments(path);
  const name = segments.at(-1) ?? path;
  const trail = segments.length > 1 ? segments.join(' › ') : `工作区 › ${name}`;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-border/70 bg-card shadow-[var(--shadow-2xs)]">
        <FileGlyph path={path} className="size-4 text-foreground/70" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[15px] leading-5 font-semibold tracking-[-0.01em]" title={path}>
            {name}
          </span>
          <span className="shrink-0 rounded border border-border/70 bg-muted/50 px-1.5 font-mono text-[10px] leading-4 text-muted-foreground">
            {fileTypeLabel(path)}
          </span>
        </div>
        <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={path}>
          {trail}
        </p>
      </div>
    </div>
  );
}

function IconAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="text-muted-foreground hover:text-foreground"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function IconCluster({
  fullscreen,
  showClose,
  onOpenLocation,
  onToggleFullscreen,
  onCopyPath,
  onClose,
}: {
  fullscreen: boolean;
  showClose: boolean;
  onOpenLocation: () => void;
  onToggleFullscreen: () => void;
  onCopyPath: () => void;
  onClose: () => void;
}) {
  const fullscreenLabel = fullscreen ? '退出全屏' : '全屏';
  return (
    <div className="flex shrink-0 items-center gap-0.5 rounded-xl border border-border/60 bg-muted/25 p-0.5">
      <IconAction label="在资源管理器中打开" onClick={onOpenLocation}>
        <FolderOpen />
      </IconAction>
      <IconAction label={fullscreenLabel} onClick={onToggleFullscreen}>
        {fullscreen ? <Minimize2 /> : <Maximize2 />}
      </IconAction>
      <IconAction label="复制文件路径" onClick={onCopyPath}>
        <ClipboardCopy />
      </IconAction>
      {showClose && (
        <IconAction label="关闭文件" onClick={onClose}>
          <X />
        </IconAction>
      )}
    </div>
  );
}

function PrimaryActions({
  path,
  editing,
  dirty,
  saving,
  hasMaterial,
  onAsk,
  onStartEdit,
  onCancelEdit,
  onSave,
}: Pick<ToolbarProps, 'path' | 'editing' | 'dirty' | 'saving' | 'hasMaterial' | 'onAsk' | 'onStartEdit' | 'onCancelEdit' | 'onSave'>) {
  if (!path || hasMaterial) return null;
  if (editing) {
    return (
      <div className="flex shrink-0 items-center gap-1.5">
        <Button size="sm" disabled={saving || !dirty} onClick={onSave}>
          {saving ? '保存中…' : '保存'}
        </Button>
        <Button variant="outline" size="sm" onClick={onCancelEdit}>
          取消
        </Button>
      </div>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Button
        variant="outline"
        size="sm"
        className="border-state-warning/35 bg-[var(--page-wash-gold)] hover:bg-[var(--state-attention-bg)]"
        onClick={onAsk}
      >
        用此文件提问
      </Button>
      <Button size="sm" onClick={onStartEdit}>
        编辑
      </Button>
    </div>
  );
}

function CompactToolbar(props: ToolbarProps) {
  const { path, fullscreen, onOpenExplorer, onOpenLocation, onToggleFullscreen, onCopyPath, onClose } = props;
  if (!path) {
    return (
      <div className="flex min-h-12 items-center gap-2 border-b border-border/60 bg-background/50 px-3 py-2">
        <Button variant="outline" size="icon" className="size-9 shrink-0" aria-label="打开文件目录" onClick={onOpenExplorer}>
          <Folder />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-medium tracking-[0.18em] text-muted-foreground">阅览台</p>
          <p className="truncate text-xs text-muted-foreground">从目录抽屉选择一份资料</p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 border-b border-border/60 bg-background/50 px-3 py-2">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="icon" className="size-9 shrink-0" aria-label="打开文件目录" onClick={onOpenExplorer}>
          <Folder />
        </Button>
        <FileIdentity path={path} />
        <Button variant="ghost" size="icon" className="size-9 shrink-0" aria-label="关闭文件" onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
        <IconCluster
          fullscreen={fullscreen}
          showClose={false}
          onOpenLocation={onOpenLocation}
          onToggleFullscreen={onToggleFullscreen}
          onCopyPath={onCopyPath}
          onClose={onClose}
        />
        <PrimaryActions {...props} />
      </div>
    </div>
  );
}

function WideToolbar(props: ToolbarProps) {
  const { path, fullscreen, onOpenLocation, onToggleFullscreen, onCopyPath, onClose } = props;
  if (!path) {
    return (
      <div className="flex min-h-14 items-center gap-2 border-b border-border/60 bg-background/50 px-5 py-2 text-xs text-muted-foreground">
        <span className="text-[10px] font-medium tracking-[0.18em]">阅览台</span>
        <span className="text-border">/</span>
        <span>从目录抽屉选择一份资料</span>
      </div>
    );
  }
  return (
    <div className="flex min-h-14 items-center gap-3 border-b border-border/60 bg-background/50 px-5 py-2">
      <FileIdentity path={path} />
      <div className="flex shrink-0 items-center gap-1.5">
        <IconCluster
          fullscreen={fullscreen}
          showClose
          onOpenLocation={onOpenLocation}
          onToggleFullscreen={onToggleFullscreen}
          onCopyPath={onCopyPath}
          onClose={onClose}
        />
        <PrimaryActions {...props} />
      </div>
    </div>
  );
}

export default function FileToolbar(props: ToolbarProps) {
  return props.compact ? <CompactToolbar {...props} /> : <WideToolbar {...props} />;
}
