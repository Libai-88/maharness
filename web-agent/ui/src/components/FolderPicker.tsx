import { useEffect, useState } from 'react';
import { workspacesApi } from '../api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

type FolderResult = Awaited<ReturnType<typeof workspacesApi.folders>>;

function FolderList({ result, loading, browse }: { result?: FolderResult; loading: boolean; browse: (target?: string) => void }) {
  return (
    <div className="flex max-h-64 flex-col overflow-auto">
      {result && result.parent !== result.path && (
        <Button variant="ghost" className="justify-start" disabled={loading} onClick={() => browse(result.parent)}>
          上一级
        </Button>
      )}
      {result?.folders.map((item) => (
        <Button key={item.path} variant="ghost" className="justify-start" disabled={loading} onClick={() => browse(item.path)}>
          {item.name}
        </Button>
      ))}
    </div>
  );
}

function FolderPickerBody({
  path,
  setPath,
  loading,
  error,
  result,
  browse,
  allowAnyFolder,
  onSelect,
}: {
  path: string;
  setPath: (value: string) => void;
  loading: boolean;
  error: string;
  result?: FolderResult;
  browse: (target?: string) => void;
  allowAnyFolder: boolean;
  onSelect: (path: string) => void;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>选择文件夹</DialogTitle>
        <DialogDescription>从本机目录中选择。</DialogDescription>
      </DialogHeader>
      <div className="flex gap-2">
        <Input
          aria-label="浏览路径"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !loading) browse(path.trim());
          }}
        />
        <Button variant="outline" disabled={loading || !path.trim()} onClick={() => browse(path.trim())}>
          前往
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          加载中…
        </p>
      )}
      <FolderList result={result} loading={loading} browse={browse} />
      <Button
        disabled={loading || (!allowAnyFolder && !result?.selectable) || path !== result?.path}
        onClick={() => result && onSelect(result.path)}
      >
        选择此文件夹
      </Button>
    </>
  );
}

export default function FolderPicker({
  initialPath,
  onSelect,
  onClose,
  allowAnyFolder = false,
  showHidden = false,
}: {
  initialPath?: string;
  onSelect: (path: string) => void;
  onClose: () => void;
  allowAnyFolder?: boolean;
  showHidden?: boolean;
}) {
  const [path, setPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<FolderResult>();
  async function browse(target?: string) {
    setLoading(true);
    setError('');
    try {
      const folder = await workspacesApi.folders(target, showHidden);
      setResult(folder);
      setPath(folder.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void browse(initialPath || undefined);
  }, [initialPath]);
  return (
    <Dialog
      modal={false}
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <FolderPickerBody
          path={path}
          setPath={setPath}
          loading={loading}
          error={error}
          result={result}
          browse={browse}
          allowAnyFolder={allowAnyFolder}
          onSelect={onSelect}
        />
      </DialogContent>
    </Dialog>
  );
}
