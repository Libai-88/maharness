import { lazy, Suspense, useRef, useState } from 'react';
import type { ChatComposerController } from '../../hooks/useChatComposer';
import { materialApi, type Material } from '../../material-api';
import { fileApi } from '../../api';
import { toast } from 'sonner';
import { ArrowUp, FileText, Folder, FolderOpen, ImagePlus, Paperclip, X } from 'lucide-react';
import { MAX_COMPOSER_IMAGES } from '../../hooks/useComposerImages';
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
const loadUploadTray = () => import('./ComposerUploadTray');
const ComposerUploadTray = lazy(loadUploadTray);

/** 工作区文件选择器：面包屑路径 + 目录下钻 + 点文件即登记为附件。 */
function WorkspaceEntryButton({
  entry,
  directory,
  session,
  onList,
  onPick,
}: {
  entry: { name: string; type: string };
  directory: string;
  session?: string;
  onList: (path: string) => Promise<void>;
  onPick: (material: Material) => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-9 justify-start gap-2 rounded-lg px-3 text-sm font-normal"
      onClick={() => {
        const path = directory === '.' ? entry.name : `${directory}/${entry.name}`;
        if (entry.type === 'dir') {
          void onList(path);
          return;
        }
        void materialApi
          .register(path, session)
          .then((material) => {
            onPick(material);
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
  );
}

function WorkspacePickerBody({
  directory,
  entries,
  busy,
  session,
  onList,
  onPick,
}: {
  directory: string;
  entries: { name: string; type: string }[];
  busy: boolean;
  session?: string;
  onList: (path: string) => Promise<void>;
  onPick: (material: Material) => void;
}) {
  return (
    <>
      <div className="flex items-center gap-1 px-1 pb-1">
        {directory !== '.' && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="上一级"
            onClick={() => void onList(directory.split('/').slice(0, -1).join('/') || '.')}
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
        <WorkspaceEntryButton key={entry.name} entry={entry} directory={directory} session={session} onList={onList} onPick={onPick} />
      ))}
      {!entries.length && !busy && <p className="px-3 py-6 text-center text-sm text-muted-foreground">此目录没有文件</p>}
    </>
  );
}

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
  const pick = (material: Material) => {
    onPick(material);
    setOpen(false);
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
        <WorkspacePickerBody directory={directory} entries={entries} busy={busy} session={session} onList={list} onPick={pick} />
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

/** 添加对话图片：选中的图片加入本地草稿，发送时随消息提交；也支持粘贴/拖入。 */
function ComposerImagePicker({ composer }: { composer: ChatComposerController }) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={picker}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="sr-only"
        aria-label="添加对话图片"
        onChange={(event) => {
          void composer.addImages(Array.from(event.target.files ?? []));
          event.target.value = '';
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="rounded-full"
        data-testid="add-image-btn"
        disabled={composer.images.length >= MAX_COMPOSER_IMAGES}
        title="选择图片，也可以直接粘贴或拖入"
        onClick={() => picker.current?.click()}
      >
        <ImagePlus className="text-muted-foreground" />
        添加图片
      </Button>
    </>
  );
}

/** 待发送图片缩略图，点叉移除。 */
function ComposerImageDrafts({ composer }: { composer: ChatComposerController }) {
  if (!composer.images.length) return null;
  return (
    <div className="flex flex-wrap gap-2" data-testid="composer-images">
      {composer.images.map((url, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 图片草稿没有独立 id，位置与内容摘要共同定位
        <div key={`${index}-${url.slice(-12)}`} className="relative">
          <img src={url} alt={`待发送图片 ${index + 1}`} className="size-16 rounded-lg border border-border/60 object-cover" />
          <button
            type="button"
            aria-label={`移除图片 ${index + 1}`}
            className="absolute -top-1.5 -right-1.5 inline-flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm hover:text-foreground"
            onClick={() => composer.removeImage(index)}
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** 资料预览对话框（拆出以控制主组件函数长度）。 */
function MaterialPreviewDialog({ material, onClose }: { material?: Material; onClose: () => void }) {
  return (
    <Dialog
      open={Boolean(material)}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogContent className="flex h-[85dvh] max-w-5xl flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{material?.name ?? '文件预览'}</DialogTitle>
        </DialogHeader>
        {material && (
          <Suspense fallback={<Spinner />}>
            <MaterialViewer material={material} />
          </Suspense>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AttachmentBar({
  composer,
  upload,
  full,
}: {
  composer: ChatComposerController;
  upload: React.RefObject<HTMLInputElement | null>;
  full: boolean;
}) {
  return (
    <div className="chat-attach-row flex flex-wrap items-center gap-1.5">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="rounded-full"
        disabled={composer.uploading || full}
        onClick={() => {
          void loadUploadTray();
          upload.current?.click();
        }}
      >
        {composer.uploading ? <Spinner /> : <Paperclip className="text-muted-foreground" />}
        添加文件
      </Button>
      <ComposerImagePicker composer={composer} />
      <WorkspacePicker
        key={composer.sessionKey}
        session={composer.sessionKey}
        disabled={full || !composer.sessionKey}
        onPick={composer.addMaterial}
      />
      <span className="chat-attach-hint pl-1.5 text-[11px] text-muted-foreground/80">
        可拖入或粘贴图片 · 图片 ≤3 MB/最多 {MAX_COMPOSER_IMAGES} 张 · 文件 ≤20 MB/最多 10 个
      </span>
    </div>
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
      <AttachmentBar composer={composer} upload={upload} full={full} />
      {composer.uploads.length > 0 && (
        <Suspense fallback={null}>
          <ComposerUploadTray composer={composer} />
        </Suspense>
      )}
      <ComposerImageDrafts composer={composer} />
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
      <MaterialPreviewDialog material={viewing} onClose={() => setViewing(undefined)} />
    </section>
  );
}
