import { useEffect, useState } from 'react';
import { workspacesApi } from '../api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

export default function FolderPicker({ initialPath, onSelect, onClose, allowAnyFolder = false, showHidden = false }: {
  initialPath?: string;
  onSelect: (path: string) => void;
  onClose: () => void;
  allowAnyFolder?: boolean;
  showHidden?: boolean;
}) {
  const [path, setPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Awaited<ReturnType<typeof workspacesApi.folders>>>();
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
  useEffect(() => { void browse(initialPath || undefined); }, [initialPath]);
  return (
    <Dialog modal={false} open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>选择文件夹</DialogTitle><DialogDescription>从本机目录中选择。</DialogDescription></DialogHeader>
        <div className="flex gap-2">
          <Input aria-label="浏览路径" value={path} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !loading) void browse(path.trim()); }} />
          <Button variant="outline" disabled={loading || !path.trim()} onClick={() => void browse(path.trim())}>前往</Button>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {loading && <p role="status" className="text-sm text-muted-foreground">加载中…</p>}
        <div className="flex max-h-64 flex-col overflow-auto">
          {result && result.parent !== result.path && <Button variant="ghost" className="justify-start" disabled={loading} onClick={() => void browse(result.parent)}>上一级</Button>}
          {result?.folders.map((item) => <Button key={item.path} variant="ghost" className="justify-start" disabled={loading} onClick={() => void browse(item.path)}>{item.name}</Button>)}
        </div>
        <Button disabled={loading || (!allowAnyFolder && !result?.selectable) || path !== result?.path} onClick={() => result && onSelect(result.path)}>选择此文件夹</Button>
      </DialogContent>
    </Dialog>
  );
}
