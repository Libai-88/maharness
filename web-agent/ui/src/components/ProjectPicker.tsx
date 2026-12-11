import { useState } from 'react';
import { workspacesApi } from '../api';
import type { WorkspaceInfo } from '../types';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import FolderPicker from './FolderPicker';

export function projectLabel(project: WorkspaceInfo) {
  return project.name || project.path.split(/[\\/]/).filter(Boolean).at(-1) || project.path;
}

export default function ProjectPicker({ projects, selected, onSelect, onAdd }: {
  projects: WorkspaceInfo[];
  selected: string;
  onSelect: (id: string) => void;
  onAdd: (project: WorkspaceInfo) => void;
}) {
  const [open, setOpen] = useState(false);
  const [folderPicker, setFolderPicker] = useState(false);
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  return (
    <div className="flex gap-2 px-3 pb-2">
      <Select value={selected} onValueChange={onSelect}>
        <SelectTrigger className="min-w-0 flex-1" aria-label="会话项目"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">全部会话</SelectItem>
          {projects.filter((project) => !project.dangerous).map((project) => (
            <SelectItem key={project.id} value={project.id}>{projectLabel(project)}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button size="sm" variant="outline" onClick={() => { setName(''); setPath(''); setError(''); setOpen(true); }}>新建项目</Button>
      <Dialog open={open} onOpenChange={(value) => { if (!saving) setOpen(value); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建项目</DialogTitle>
            <DialogDescription>项目内的会话会使用同一个本地文件夹。</DialogDescription>
          </DialogHeader>
          <form className="flex flex-col gap-3" onSubmit={async (event) => {
            event.preventDefault();
            if (saving || !name.trim() || !path.trim()) return;
            setSaving(true);
            setError('');
            try {
              onAdd(await workspacesApi.add(path.trim(), name.trim()));
              setOpen(false);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setSaving(false);
            }
          }}>
            <Input aria-label="项目名称" placeholder="项目名称" maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
            <div className="flex gap-2">
              <Input aria-label="项目文件夹" placeholder="文件夹绝对路径" value={path} onChange={(event) => setPath(event.target.value)} />
              <Button type="button" variant="outline" onClick={() => { setOpen(false); setFolderPicker(true); }}>浏览文件夹</Button>
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={saving || !name.trim() || !path.trim()}>创建项目</Button>
          </form>
        </DialogContent>
      </Dialog>
      {folderPicker && <FolderPicker initialPath={path.trim() || projects.find((project) => project.current)?.path} onSelect={(folder) => { setPath(folder); setFolderPicker(false); setOpen(true); }} onClose={() => { setFolderPicker(false); setOpen(true); }} />}
    </div>
  );
}
