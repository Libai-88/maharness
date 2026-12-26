import { useState } from 'react';
import { Loader2, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import type { MemoryBlockWire, MemoryLimitsWire } from '@/generated/contracts';
import { formatMemoryTime } from '@/memory-format';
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
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

interface Props {
  blocks: MemoryBlockWire[];
  limits?: MemoryLimitsWire;
  busy: boolean;
  onSave: (name: string, content: string) => Promise<boolean>;
  onDelete: (name: string) => Promise<boolean>;
}

interface BlockFormProps {
  initial?: MemoryBlockWire;
  limits?: MemoryLimitsWire;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (name: string, content: string) => Promise<boolean>;
}

function BlockRow({ block, busy, onEdit, onDelete }: { block: MemoryBlockWire; busy: boolean; onEdit: () => void; onDelete: () => void }) {
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-mono text-sm font-medium">{block.name}</p>
          <p className="text-[11px] text-muted-foreground">更新于 {formatMemoryTime(block.ts)}</p>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" disabled={busy} onClick={onEdit}>
            <Pencil />
            编辑
          </Button>
          <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={onDelete}>
            <Trash2 />
            删除
          </Button>
        </div>
      </div>
      <p className="whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">{block.content}</p>
    </li>
  );
}

function validateBlock(name: string, content: string, nameMax: number, contentMax: number): string | null {
  const trimmedName = name.trim();
  const trimmedContent = content.trim();
  if (!trimmedName) return '请填写核心块名称';
  if (trimmedName.length > nameMax) return `名称不能超过 ${nameMax} 个字符`;
  if (!trimmedContent) return '请填写核心块内容';
  if (trimmedContent.length > contentMax) return `内容不能超过 ${contentMax} 个字符`;
  return null;
}

interface BlockFieldsProps {
  name: string;
  content: string;
  nameMax: number;
  contentMax: number;
  nameLocked: boolean;
  onNameChange: (value: string) => void;
  onContentChange: (value: string) => void;
}

function BlockFields({ name, content, nameMax, contentMax, nameLocked, onNameChange, onContentChange }: BlockFieldsProps) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="memory-block-name">核心块名称</Label>
        <Input
          id="memory-block-name"
          value={name}
          maxLength={nameMax}
          readOnly={nameLocked}
          placeholder="例如：user-preferences"
          onChange={(event) => onNameChange(event.target.value)}
        />
        <p className="text-[11px] text-muted-foreground">使用字母、数字、短横线或下划线命名；编辑时名称不可变。</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="memory-block-content">常驻内容</Label>
        <Textarea
          id="memory-block-content"
          rows={4}
          maxLength={contentMax}
          value={content}
          placeholder="例如：回复默认使用中文，结论先行；涉及文件写入前先说明影响范围。"
          onChange={(event) => onContentChange(event.target.value)}
        />
        <p className="text-[11px] text-muted-foreground">
          {content.trim().length} / {contentMax} 字 · 每轮对话自动注入，请保持精炼
        </p>
      </div>
    </>
  );
}

function BlockForm({ initial, limits, busy, onCancel, onSubmit }: BlockFormProps) {
  const [name, setName] = useState(initial?.name ?? '');
  const [content, setContent] = useState(initial?.content ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const nameMax = limits?.blockNameMax ?? 64;
  const contentMax = limits?.blockContentMax ?? 8000;

  const submit = async () => {
    const invalid = validateBlock(name, content, nameMax, contentMax);
    setProblem(invalid);
    if (invalid) return;
    const ok = await onSubmit(name.trim(), content.trim());
    if (ok && !initial) {
      setName('');
      setContent('');
    }
  };

  return (
    <form
      data-testid="memory-block-form"
      className="flex flex-col gap-3 rounded-xl border border-dashed border-border bg-muted/25 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <BlockFields
        name={name}
        content={content}
        nameMax={nameMax}
        contentMax={contentMax}
        nameLocked={Boolean(initial)}
        onNameChange={setName}
        onContentChange={setContent}
      />
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Save />}
          {initial ? '保存修改' : '保存核心块'}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          取消
        </Button>
      </div>
    </form>
  );
}

function BlockDeleteDialog({
  target,
  busy,
  onCancel,
  onConfirm,
}: {
  target: string | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  return (
    <AlertDialog open={target !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除核心记忆块「{target}」？</AlertDialogTitle>
          <AlertDialogDescription>删除后下一轮对话起不再注入该核心块，此操作不可撤销。</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={() => void onConfirm()}>
            删除核心块
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function MemoryBlocksCard({ blocks, limits, busy, onSave, onDelete }: Props) {
  const [formSeed, setFormSeed] = useState<{ key: number; block?: MemoryBlockWire } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const atLimit = limits ? blocks.length >= limits.blocksPerTenant : false;

  const closeForm = () => setFormSeed(null);
  const openCreate = () => setFormSeed({ key: Date.now() });
  const openEdit = (block: MemoryBlockWire) => setFormSeed({ key: Date.now(), block });
  const save = async (name: string, content: string) => {
    const ok = await onSave(name, content);
    if (ok) setFormSeed(null);
    return ok;
  };
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const ok = await onDelete(deleteTarget);
    if (ok) setDeleteTarget(null);
  };

  return (
    <Card className="settings-card" data-testid="memory-blocks-card">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle>核心记忆块</CardTitle>
          <CardDescription>每轮对话常驻注入，适合放稳定偏好与项目约束；上限 {limits?.blocksPerTenant ?? 32} 块。</CardDescription>
        </div>
        <Button size="sm" variant="outline" onClick={openCreate} disabled={busy || atLimit}>
          <Plus />
          新增核心块
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {formSeed && (
          <BlockForm key={formSeed.key} initial={formSeed.block} limits={limits} busy={busy} onCancel={closeForm} onSubmit={save} />
        )}
        {blocks.length === 0 && !formSeed ? (
          <Empty className="border border-dashed">
            <EmptyHeader>
              <EmptyTitle>还没有核心记忆块</EmptyTitle>
              <EmptyDescription>创建第一个核心块，让助手在每轮对话都记住你的长期偏好。</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="flex flex-col gap-2">
            {blocks.map((block) => (
              <BlockRow
                key={block.name}
                block={block}
                busy={busy}
                onEdit={() => openEdit(block)}
                onDelete={() => setDeleteTarget(block.name)}
              />
            ))}
          </ul>
        )}
      </CardContent>
      <BlockDeleteDialog target={deleteTarget} busy={busy} onCancel={() => setDeleteTarget(null)} onConfirm={confirmDelete} />
    </Card>
  );
}
