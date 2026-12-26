import type { MemoryFactWire, MemoryStatsWire } from '@/generated/contracts';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

interface DeleteProps {
  target: MemoryFactWire | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

function previewText(text: string): string {
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

export function MemoryFactDeleteDialog({ target, busy, onCancel, onConfirm }: DeleteProps) {
  return (
    <AlertDialog open={target !== null} onOpenChange={(open) => !open && !busy && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>永久删除这条长期记忆？</AlertDialogTitle>
          <AlertDialogDescription>
            「{target ? previewText(target.text) : ''}」将从记忆库移除，其他记忆对它的冲突引用也会一并清理；此操作不可恢复。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <Button variant="destructive" disabled={busy} onClick={onConfirm}>
            {busy ? '删除中…' : '永久删除'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

interface CleanupProps {
  open: boolean;
  stats?: MemoryStatsWire;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function MemoryCleanupDialog({ open, stats, busy, onCancel, onConfirm }: CleanupProps) {
  const expired = stats?.expired ?? 0;
  const revoked = stats?.revoked ?? 0;
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>清理过期与已撤回的记忆？</AlertDialogTitle>
          <AlertDialogDescription>
            将永久删除 {expired} 条已过期、{revoked} 条已撤回的记忆，并清理其他记忆中的冲突引用；此操作不可恢复。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <Button variant="destructive" disabled={busy} onClick={onConfirm}>
            {busy ? '清理中…' : `清理 ${expired + revoked} 条`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
