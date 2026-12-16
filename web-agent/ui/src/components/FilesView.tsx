import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { fileApi, workspacesApi } from '../api';
import { materialApi, type Material } from '../material-api';
import { isMaterialPath, type TreeEntry } from '../files-view';
import type { WorkspaceInfo } from '../workspace-types';
import { useElementWidth } from '@/hooks/use-element-width';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import FrameworkChangesPanel from './FrameworkChangesPanel';
import FilesDrawer from './files/FilesDrawer';
import FileViewer from './files/FileViewer';

export default function FilesView({
  onFrameworkTask,
  onUseMaterial,
  onSelectProject,
  sessionId,
  sessionWorkspace,
  workspaceId,
}: {
  onFrameworkTask: (id: string, message: string) => void;
  onUseMaterial?: (material: Material, quote?: string) => void;
  onSelectProject?: (id: string) => void;
  sessionId?: string;
  sessionWorkspace?: string;
  workspaceId?: string;
}) {
  const [current, setCurrent] = useState('');
  const [material, setMaterial] = useState<Material>();
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
  const [wsOpen, setWsOpen] = useState(false);
  const [roots, setRoots] = useState<TreeEntry[] | null>(null);
  const [preview, setPreview] = useState<{ path: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<{ path: string; size: number }[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [pendingLeave, setPendingLeave] = useState<{ action: () => void } | null>(null);
  const fileRequest = useRef(0);
  const { ref: rootRef, width } = useElementWidth<HTMLDivElement>();
  const compact = width < 900;
  const dirty = editing && preview !== null && draft !== preview.text;

  const loadWorkspaces = useCallback(async () => {
    try {
      const items = await workspacesApi.list();
      setWorkspaces(items);
      setCurrent(
        sessionWorkspace ??
          items.find((item) => item.id === workspaceId)?.path ??
          items.find((item) => item.current)?.path ??
          items[0]?.path ??
          '',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [sessionWorkspace, workspaceId]);
  const loadRoot = useCallback(async () => {
    try {
      const result = await fileApi.tree('.', sessionId, workspaceId);
      setRoots(result.entries);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [sessionId, workspaceId]);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);
  useEffect(() => {
    if (!current) return;
    fileRequest.current++;
    setMaterial(undefined);
    setPreview(null);
    setEditing(false);
    setSearch('');
    setResults(null);
    setRoots(null);
    void loadRoot();
  }, [current, loadRoot, sessionId]);
  useEffect(() => {
    if (!search.trim()) {
      setResults(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      fileApi
        .search(search.trim(), sessionId, workspaceId)
        .then((result) => {
          if (alive) setResults(result.results);
        })
        .catch((err) => {
          if (alive) setError(String(err));
        });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [search, sessionId, workspaceId]);

  const openFile = async (path: string) => {
    const requestId = ++fileRequest.current;
    try {
      if (isMaterialPath(path)) {
        const item = await materialApi.register(path, sessionId, workspaceId);
        if (fileRequest.current !== requestId) return;
        setMaterial(item);
        setPreview({ path, text: '' });
        setEditing(false);
        setExplorerOpen(false);
        setError(null);
        return;
      }
      const result = await fileApi.read(path, sessionId, workspaceId);
      if (fileRequest.current !== requestId) return;
      setMaterial(undefined);
      setPreview({ path, text: result.text });
      setEditing(false);
      setExplorerOpen(false);
      setError(null);
    } catch (err) {
      if (fileRequest.current === requestId) setError(err instanceof Error ? err.message : String(err));
    }
  };
  const save = async () => {
    if (!preview || !editing || saving) return;
    setSaving(true);
    try {
      await fileApi.write(preview.path, draft, sessionId, workspaceId);
      setPreview({ path: preview.path, text: draft });
      setEditing(false);
      toast.success(`已保存 ${preview.path}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };
  const closeFile = () => {
    fileRequest.current++;
    setMaterial(undefined);
    setPreview(null);
    setEditing(false);
    setFullscreen(false);
  };
  const guardLeave = (action: () => void) => {
    if (editing && preview && draft !== preview.text) {
      setPendingLeave({ action });
      return;
    }
    action();
  };
  const requestOpen = (path: string) => {
    if (path === preview?.path) return;
    guardLeave(() => void openFile(path));
  };
  const handleSelectWorkspace = (workspace: WorkspaceInfo) => {
    if (sessionId || workspaceId) onSelectProject?.(workspace.id);
    else
      void workspacesApi
        .switchTo(workspace.path)
        .then(loadWorkspaces)
        .catch((err) => setError(String(err)));
  };
  const selectWorkspace = (workspace: WorkspaceInfo) => {
    if (workspace.path === current) return;
    guardLeave(() => handleSelectWorkspace(workspace));
  };
  const handleAddWorkspace = async (path: string) => {
    try {
      const workspace = await workspacesApi.add(path);
      if (sessionId || workspaceId) onSelectProject?.(workspace.id);
      else await workspacesApi.switchTo(workspace.path);
      await loadWorkspaces();
    } catch (err) {
      setError(String(err));
    }
  };
  const copyPath = () => {
    const path = material?.path ?? preview?.path;
    if (!path) return;
    if (!navigator.clipboard) {
      toast.error('当前环境不支持复制文件路径');
      return;
    }
    navigator.clipboard
      .writeText(path)
      .then(() => toast.success('已复制文件路径'))
      .catch((err) => toast.error(String(err)));
  };
  const openLocation = () => {
    const path = material?.path ?? preview?.path;
    if (path) void fileApi.open(path, sessionId, workspaceId).catch((err) => toast.error(String(err)));
  };
  const askFile = () => {
    if (!preview || material) return;
    void materialApi
      .register(preview.path, sessionId, workspaceId)
      .then((item) => onUseMaterial?.(item))
      .catch((err) => toast.error(String(err)));
  };

  const explorer = (
    <FilesDrawer
      current={current}
      roots={roots}
      workspaces={workspaces}
      wsOpen={wsOpen}
      search={search}
      results={results}
      selected={preview?.path ?? ''}
      sessionId={sessionId}
      workspaceId={workspaceId}
      onWsOpenChange={setWsOpen}
      onSelectWorkspace={selectWorkspace}
      onAddWorkspace={handleAddWorkspace}
      onSearchChange={setSearch}
      onRefresh={() => void loadRoot()}
      onOpen={requestOpen}
      frameworkSlot={<FrameworkChangesPanel onTask={onFrameworkTask} />}
    />
  );
  const viewer = (
    <FileViewer
      compact={fullscreen ? false : compact}
      fullscreen={fullscreen}
      material={material ?? null}
      preview={preview}
      editing={editing}
      draft={draft}
      dirty={dirty}
      saving={saving}
      onOpenExplorer={() => setExplorerOpen(true)}
      onOpenLocation={openLocation}
      onToggleFullscreen={() => setFullscreen(!fullscreen)}
      onCopyPath={copyPath}
      onClose={() => guardLeave(closeFile)}
      onAsk={askFile}
      onStartEdit={() => {
        if (!preview) return;
        setDraft(preview.text);
        setEditing(true);
      }}
      onCancelEdit={() => setEditing(false)}
      onSave={() => void save()}
      onDraftChange={setDraft}
      onUseMaterial={onUseMaterial}
    />
  );

  return (
    <div ref={rootRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {error && (
        <Alert variant="destructive" className="mx-3 mt-3 w-auto shrink-0">
          <AlertTitle>文件操作失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {!compact && (
          <aside className="w-[272px] shrink-0 border-r border-border/70 bg-card/45" data-testid="files-drawer">
            {explorer}
          </aside>
        )}
        {fullscreen ? (
          <Dialog open onOpenChange={setFullscreen}>
            <DialogContent
              className="flex h-[90dvh] max-h-[90dvh] w-[94vw] max-w-[94vw] flex-col gap-0 overflow-hidden rounded-2xl border-border/70 bg-background p-0 sm:max-w-[94vw]"
              showCloseButton={false}
            >
              <DialogHeader className="sr-only">
                <DialogTitle>{preview?.path ?? '文件预览'}</DialogTitle>
                <DialogDescription>文件预览与编辑</DialogDescription>
              </DialogHeader>
              {viewer}
            </DialogContent>
          </Dialog>
        ) : (
          viewer
        )}
      </div>
      {compact && (
        <Sheet open={explorerOpen} onOpenChange={setExplorerOpen}>
          <SheetContent side="left" className="w-[min(20rem,88vw)] gap-0 p-0 sm:max-w-[20rem]">
            <SheetHeader className="border-b border-border/60 px-4 py-3 pr-10 text-left">
              <SheetTitle className="text-sm font-medium">目录抽屉</SheetTitle>
              <SheetDescription className="sr-only">切换工作区、浏览文件与版本状态</SheetDescription>
            </SheetHeader>
            <div className="flex min-h-0 flex-1 flex-col">{explorer}</div>
          </SheetContent>
        </Sheet>
      )}
      <AlertDialog
        open={pendingLeave !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLeave(null);
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle>
            <AlertDialogDescription>
              {preview?.path ? `「${preview.path}」还有改动没有保存。` : '当前文件还有改动没有保存。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>继续编辑</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const action = pendingLeave?.action;
                setPendingLeave(null);
                action?.();
              }}
            >
              放弃修改
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
