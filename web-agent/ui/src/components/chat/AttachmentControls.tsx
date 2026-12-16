import { lazy, Suspense, useRef, useState } from 'react';
import type { ChatComposerController } from '../../hooks/useChatComposer';
import { materialApi, type Material } from '../../material-api';
import { fileApi } from '../../api';
import { toast } from 'sonner';
import { ArrowUp, FileText, Folder, FolderOpen, Paperclip, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Attachment,
  AttachmentActions,
  AttachmentAction,
  AttachmentContent,
  AttachmentMedia,
  AttachmentTitle,
} from '@/components/ui/attachment';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
const MaterialViewer = lazy(() => import('../MaterialViewer'));

/** 工作区文件选择器：面包屑路径 + 目录下钻 + 点文件即登记为附件。 */
function WorkspacePicker({ disabled, onPick, session }: { disabled: boolean; onPick: (material: Material) => void; session?: string }) {
  const [directory, setDirectory] = useState('.');
  const [entries, setEntries] = useState<{ name: string; type: string }[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const list = async (path: string) => {
    setBusy(true);
    try {
      const tree = await fileApi.tree(path, session);
      setEntries(tree.entries);
      setDirectory(path);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) void list('.');
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="rounded-full" disabled={disabled}>
          <FolderOpen className="text-muted-foreground" />
          选择工作区文件
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex max-h-80 w-80 flex-col gap-1 overflow-auto p-2">
        <div className="flex items-center gap-1 px-1 pb-1">
          {directory !== '.' && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="上一级"
              onClick={() => void list(directory.split('/').slice(0, -1).join('/') || '.')}
            >
              <ArrowUp />
            </Button>
          )}
          <p className="min-w-0 truncate text-[12px] text-muted-foreground">{directory === '.' ? '工作区根目录' : directory}</p>
        </div>
        {busy && (
          <div className="flex justify-center py-3">
            <Spinner />
          </div>
        )}
        {entries.map((entry) => (
          <Button
            key={entry.name}
            type="button"
            variant="ghost"
            size="sm"
            className="h-9 justify-start gap-2 rounded-lg px-3 text-sm font-normal"
            onClick={() => {
              const path = directory === '.' ? entry.name : `${directory}/${entry.name}`;
              if (entry.type === 'dir') {
                void list(path);
                return;
              }
              void materialApi
                .register(path, session)
                .then((material) => {
                  onPick(material);
                  setOpen(false);
                })
                .catch((error) => toast.error(String(error)));
            }}
          >
            {entry.type === 'dir' ? (
              <Folder className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <FileText className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 flex-1 truncate text-left">{entry.name}</span>
          </Button>
        ))}
        {!entries.length && !busy && <p className="px-3 py-6 text-center text-sm text-muted-foreground">此目录没有文件</p>}
      </PopoverContent>
    </Popover>
  );
}

/** 已选附件：一枚胶囊，点名字预览、点叉移除。 */
function MaterialChip({ material, onView, onRemove }: { material: Material; onView: () => void; onRemove: () => void }) {
  return (
    <Attachment size="xs" className="rounded-full bg-muted/40">
      <AttachmentMedia variant="icon" className="bg-transparent">
        <FileText className="text-muted-foreground" />
      </AttachmentMedia>
      <AttachmentContent>
        <AttachmentTitle>
          <button type="button" className="max-w-40 truncate text-left hover:underline" onClick={onView}>
            {material.name}
          </button>
        </AttachmentTitle>
      </AttachmentContent>
      <AttachmentActions>
        <AttachmentAction aria-label={`移除附件 ${material.name}`} onClick={onRemove}>
          <X />
        </AttachmentAction>
      </AttachmentActions>
    </Attachment>
  );
}

export default function AttachmentControls({ composer }: { composer: ChatComposerController }) {
  const upload = useRef<HTMLInputElement>(null);
  const [viewing, setViewing] = useState<Material>();
  const full = composer.materials.length >= 10;
  return (
    <section className="chat-attach-bar flex flex-col gap-2" aria-label="任务附件">
      <input
        ref={upload}
        type="file"
        multiple
        className="sr-only"
        aria-label="上传任务文件"
        onChange={(event) => {
          void composer.uploadFiles(Array.from(event.target.files ?? []));
          event.target.value = '';
        }}
      />
      <div className="chat-attach-row flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="rounded-full"
          disabled={composer.uploading || full}
          onClick={() => upload.current?.click()}
        >
          {composer.uploading ? <Spinner /> : <Paperclip className="text-muted-foreground" />}
          添加文件
        </Button>
        <WorkspacePicker
          key={composer.sessionKey}
          session={composer.sessionKey}
          disabled={full || !composer.sessionKey}
          onPick={composer.addMaterial}
        />
        <span className="chat-attach-hint pl-1.5 text-[11px] text-muted-foreground/80">可拖入文件 · 单个 ≤20 MB · 最多 10 个</span>
      </div>
      {composer.materials.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {composer.materials.map((material) => (
            <MaterialChip
              key={material.id}
              material={material}
              onView={() => setViewing(material)}
              onRemove={() => composer.setMaterials((previous) => previous.filter((item) => item.id !== material.id))}
            />
          ))}
        </div>
      )}
      <Dialog
        open={Boolean(viewing)}
        onOpenChange={(value) => {
          if (!value) setViewing(undefined);
        }}
      >
        <DialogContent className="flex h-[85dvh] max-w-5xl flex-col sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle>{viewing?.name ?? '文件预览'}</DialogTitle>
          </DialogHeader>
          {viewing && (
            <Suspense fallback={<Spinner />}>
              <MaterialViewer material={viewing} />
            </Suspense>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
