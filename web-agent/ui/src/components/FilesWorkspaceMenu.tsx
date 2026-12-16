/**
 * ui/src/components/FilesWorkspaceMenu.tsx —— 文件页的工作区切换 / 新增 / 浏览
 *
 * 从 FilesView 拆出：Popover、Command 列表、添加表单和 FolderPicker 都是独立交互，
 * 放在主文件里会把 FilesView 的行数和圈复杂度一起推高。
 */
import { useState } from 'react';
import { Check, ChevronsUpDown, Folder, FolderOpen, Plus } from 'lucide-react';
import type { WorkspaceInfo } from '../workspace-types';
import { workspaceLabel } from '../workspace-label';
import { Button } from './ui/button';
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from './ui/command';
import { Field, FieldLabel } from './ui/field';
import { Input } from './ui/input';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Separator } from './ui/separator';
import FolderPicker from './FolderPicker';

function WorkspaceCommandList({
  current,
  workspaces,
  onSelect,
}: {
  current: string;
  workspaces: WorkspaceInfo[];
  onSelect: (workspace: WorkspaceInfo) => void;
}) {
  return (
    <Command>
      <CommandList>
        <CommandEmpty>暂无工作区</CommandEmpty>
        <CommandGroup heading="工作区">
          {workspaces
            .filter((workspace) => !workspace.dangerous)
            .map((workspace) => (
              <CommandItem key={workspace.id} value={workspace.path} onSelect={() => onSelect(workspace)}>
                <Folder />
                <span className="min-w-0 flex-1 truncate" title={workspace.path}>
                  {workspaceLabel(workspace)}
                </span>
                {workspace.path === current && <Check />}
              </CommandItem>
            ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

function AddWorkspaceForm({
  value,
  onChange,
  onSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
}) {
  return (
    <form className="flex items-end gap-2 p-3" onSubmit={onSubmit}>
      <Field className="flex-1">
        <FieldLabel htmlFor="workspace-path">添加工作区</FieldLabel>
        <Input id="workspace-path" value={value} onChange={(event) => onChange(event.target.value)} placeholder="添加目录（绝对路径）…" />
      </Field>
      <Button size="icon" aria-label="添加工作区" disabled={!value.trim()}>
        <Plus />
      </Button>
    </form>
  );
}

function WorkspacePopoverContent({
  current,
  workspaces,
  onClose,
  onSelect,
  onAdd,
  onBrowse,
}: {
  current: string;
  workspaces: WorkspaceInfo[];
  onClose: () => void;
  onSelect: (workspace: WorkspaceInfo) => void;
  onAdd: (path: string) => Promise<void>;
  onBrowse: () => void;
}) {
  const [newPath, setNewPath] = useState('');
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const path = newPath.trim();
    if (!path) return;
    void onAdd(path).then(() => setNewPath(''));
  };
  return (
    <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-0">
      <WorkspaceCommandList
        current={current}
        workspaces={workspaces}
        onSelect={(workspace) => {
          onClose();
          onSelect(workspace);
        }}
      />
      <Separator />
      <AddWorkspaceForm value={newPath} onChange={setNewPath} onSubmit={submit} />
      <div className="px-3 pb-3">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            onClose();
            onBrowse();
          }}
        >
          浏览文件夹
        </Button>
      </div>
    </PopoverContent>
  );
}

function WorkspacePopover({
  current,
  workspaces,
  open,
  onOpenChange,
  onSelect,
  onAdd,
  onBrowse,
}: {
  current: string;
  workspaces: WorkspaceInfo[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (workspace: WorkspaceInfo) => void;
  onAdd: (path: string) => Promise<void>;
  onBrowse: () => void;
}) {
  const currentInfo = workspaces.find((workspace) => workspace.path === current);
  const currentLabel = currentInfo ? workspaceLabel(currentInfo) : current.split(/[\\/]/).filter(Boolean).at(-1) || '选择工作区';
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className="h-auto w-full justify-start gap-2 rounded-xl border-border/70 bg-card px-3 py-2.5 text-left shadow-[var(--shadow-2xs)] hover:bg-card/85"
          aria-label={`切换工作区，${currentLabel}`}
          title={current}
        >
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-muted/60 text-foreground/75">
            <FolderOpen className="size-3.5" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{currentLabel}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <WorkspacePopoverContent
        current={current}
        workspaces={workspaces}
        onClose={() => onOpenChange(false)}
        onSelect={onSelect}
        onAdd={onAdd}
        onBrowse={onBrowse}
      />
    </Popover>
  );
}

export default function FilesWorkspaceMenu({
  current,
  workspaces,
  open,
  onOpenChange,
  onSelect,
  onAdd,
}: {
  current: string;
  workspaces: WorkspaceInfo[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (workspace: WorkspaceInfo) => void;
  onAdd: (path: string) => Promise<void>;
}) {
  const [folderPicker, setFolderPicker] = useState(false);
  return (
    <>
      <WorkspacePopover
        current={current}
        workspaces={workspaces}
        open={open}
        onOpenChange={onOpenChange}
        onSelect={onSelect}
        onAdd={onAdd}
        onBrowse={() => setFolderPicker(true)}
      />
      {folderPicker && (
        <FolderPicker
          initialPath={current}
          onClose={() => setFolderPicker(false)}
          onSelect={(path) => {
            setFolderPicker(false);
            void onAdd(path);
          }}
        />
      )}
    </>
  );
}
