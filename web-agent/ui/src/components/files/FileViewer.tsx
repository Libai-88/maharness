import { lazy, Suspense } from 'react';
import type { Material } from '../../material-api';
import { Spinner } from '@/components/ui/spinner';
import FileEmpty from './FileEmpty';
import FileFooter from './FileFooter';
import FilePaper from './FilePaper';
import FileToolbar from './FileToolbar';

const MaterialViewer = lazy(() => import('../MaterialViewer'));

interface ViewerProps {
  compact: boolean;
  fullscreen: boolean;
  material: Material | null;
  preview: { path: string; text: string } | null;
  editing: boolean;
  draft: string;
  dirty: boolean;
  saving: boolean;
  onOpenExplorer: () => void;
  onOpenLocation: () => void;
  onToggleFullscreen: () => void;
  onCopyPath: () => void;
  onClose: () => void;
  onAsk: () => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSave: () => void;
  onDraftChange: (value: string) => void;
  onUseMaterial?: (material: Material, quote?: string) => void;
}

function ViewerContent({
  compact,
  material,
  preview,
  editing,
  draft,
  dirty,
  onOpenExplorer,
  onDraftChange,
  onSave,
  onUseMaterial,
}: Pick<
  ViewerProps,
  'compact' | 'material' | 'preview' | 'editing' | 'draft' | 'dirty' | 'onOpenExplorer' | 'onDraftChange' | 'onSave' | 'onUseMaterial'
>) {
  if (material) {
    return (
      <Suspense
        fallback={
          <div className="grid min-h-0 flex-1 place-items-center">
            <Spinner />
          </div>
        }
      >
        <MaterialViewer key={material.id} material={material} embedded onUse={onUseMaterial} />
      </Suspense>
    );
  }
  if (preview) {
    return <FilePaper preview={preview} editing={editing} draft={draft} dirty={dirty} onDraftChange={onDraftChange} onSave={onSave} />;
  }
  return <FileEmpty compact={compact} onBrowse={compact ? onOpenExplorer : undefined} />;
}

export default function FileViewer(props: ViewerProps) {
  const { compact, fullscreen, material, preview, editing, draft, dirty, saving, onUseMaterial } = props;
  const path = material?.path ?? preview?.path ?? null;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background/70" data-testid="file-viewer">
      <FileToolbar
        compact={compact}
        path={path}
        editing={editing}
        dirty={dirty}
        saving={saving}
        hasMaterial={!!material}
        fullscreen={fullscreen}
        onOpenExplorer={props.onOpenExplorer}
        onOpenLocation={props.onOpenLocation}
        onToggleFullscreen={props.onToggleFullscreen}
        onCopyPath={props.onCopyPath}
        onClose={props.onClose}
        onAsk={props.onAsk}
        onStartEdit={props.onStartEdit}
        onCancelEdit={props.onCancelEdit}
        onSave={props.onSave}
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 pt-2.5 pb-3 sm:px-5 sm:pb-4">
        <ViewerContent
          compact={compact}
          material={material}
          preview={preview}
          editing={editing}
          draft={draft}
          dirty={dirty}
          onOpenExplorer={props.onOpenExplorer}
          onDraftChange={props.onDraftChange}
          onSave={props.onSave}
          onUseMaterial={onUseMaterial}
        />
      </div>
      <FileFooter
        path={preview?.path ?? null}
        hasMaterial={!!material}
        text={editing ? draft : (preview?.text ?? '')}
        editing={editing}
        dirty={dirty}
      />
    </div>
  );
}
