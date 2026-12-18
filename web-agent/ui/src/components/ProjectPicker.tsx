import { useState } from 'react';
import { Plus } from 'lucide-react';
import { workspacesApi } from '../api';
import type { WorkspaceInfo } from '../workspace-types';
import { workspaceLabel } from '../workspace-label';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import FolderPicker from './FolderPicker';
import './project-picker/project-picker-theme.css';

function ProjectForm({
  name,
  path,
  error,
  saving,
  onName,
  onPath,
  onBrowse,
  onSubmit,
}: {
  name: string;
  path: string;
  error: string;
  saving: boolean;
  onName: (value: string) => void;
  onPath: (value: string) => void;
  onBrowse: () => void;
  onSubmit: (event: React.FormEvent) => void;
}) {
  return (
    <form className="pp-form flex flex-col gap-3" onSubmit={onSubmit}>
      <div className="pp-field">
        <Input
          aria-label="工作区名称"
          placeholder="工作区名称"
          maxLength={100}
          value={name}
          onChange={(event) => onName(event.target.value)}
        />
      </div>
      <div className="pp-field">
        <div className="pp-path-row flex gap-2">
          <Input aria-label="工作区文件夹" placeholder="文件夹绝对路径" value={path} onChange={(event) => onPath(event.target.value)} />
          <Button type="button" variant="outline" className="pp-browse" onClick={onBrowse}>
            浏览文件夹
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="pp-error text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" className="pp-submit" disabled={saving || !name.trim() || !path.trim()}>
        创建工作区
      </Button>
    </form>
  );
}

function NewProjectButton({ onOpen }: { onOpen: () => void }) {
  return (
    <Button size="sm" variant="outline" className="pp-new" onClick={onOpen}>
      <Plus data-icon="inline-start" />
      新建工作区
    </Button>
  );
}

function ProjectFolderPicker({
  projects,
  initialPath,
  onSelect,
  onClose,
}: {
  projects: WorkspaceInfo[];
  initialPath: string;
  onSelect: (folder: string) => void;
  onClose: () => void;
}) {
  return (
    <FolderPicker initialPath={initialPath || projects.find((project) => project.current)?.path} onSelect={onSelect} onClose={onClose} />
  );
}

function useProjectDraft(onAdd: (project: WorkspaceInfo) => void) {
  const [open, setOpen] = useState(false);
  const [folderPicker, setFolderPicker] = useState(false);
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const reset = () => {
    setName('');
    setPath('');
    setError('');
    setOpen(true);
  };

  const submit = async (event: React.FormEvent) => {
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
  };

  return { open, setOpen, folderPicker, setFolderPicker, name, setName, path, setPath, error, saving, reset, submit };
}

function ProjectAddDialog({ projects, onAdd }: { projects: WorkspaceInfo[]; onAdd: (project: WorkspaceInfo) => void }) {
  const { open, setOpen, folderPicker, setFolderPicker, name, setName, path, setPath, error, saving, reset, submit } =
    useProjectDraft(onAdd);

  return (
    <>
      <NewProjectButton onOpen={reset} />
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!saving) setOpen(value);
        }}
      >
        <DialogContent className="pp-card">
          <DialogHeader>
            <DialogTitle>新建工作区</DialogTitle>
            <DialogDescription>同一工作区内的会话共用这个本地文件夹。</DialogDescription>
          </DialogHeader>
          <ProjectForm
            name={name}
            path={path}
            error={error}
            saving={saving}
            onName={setName}
            onPath={setPath}
            onBrowse={() => {
              setOpen(false);
              setFolderPicker(true);
            }}
            onSubmit={submit}
          />
        </DialogContent>
      </Dialog>
      {folderPicker && (
        <ProjectFolderPicker
          projects={projects}
          initialPath={path.trim()}
          onSelect={(folder) => {
            setPath(folder);
            setFolderPicker(false);
            setOpen(true);
          }}
          onClose={() => {
            setFolderPicker(false);
            setOpen(true);
          }}
        />
      )}
    </>
  );
}

export default function ProjectPicker({
  projects,
  selected,
  onSelect,
  onAdd,
}: {
  projects: WorkspaceInfo[];
  selected: string;
  onSelect: (id: string) => void;
  onAdd: (project: WorkspaceInfo) => void;
}) {
  return (
    <div className="pp-row flex gap-2 px-3 pb-2">
      <Select value={selected} onValueChange={onSelect}>
        <SelectTrigger className="pp-vol min-w-0 flex-1" aria-label="会话工作区">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="pp-list">
          <SelectItem value="all" className="pp-item">
            全部工作区
          </SelectItem>
          {projects
            .filter((project) => !project.dangerous)
            .map((project) => (
              <SelectItem key={project.id} value={project.id} className="pp-item">
                {workspaceLabel(project)}
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
      <ProjectAddDialog projects={projects} onAdd={onAdd} />
    </div>
  );
}
