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
import type { RunFileRewind } from '../run-file-api';

export default function RunFileRewindDialog({
  preview,
  busy,
  onClose,
  onApply,
}: {
  preview: RunFileRewind | null;
  busy: boolean;
  onClose: () => void;
  onApply: () => void;
}) {
  const conflicts = preview?.plan.conflicts.length ?? 0;
  const changes = preview?.plan.changes ?? [];
  return (
    <AlertDialog open={!!preview} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>回滚第 {preview ? preview.plan.turn + 1 : 0} 轮之前的文件？</AlertDialogTitle>
          <AlertDialogDescription>
            将恢复 {changes.filter((change) => change.action === 'restore').length} 个文件，删除{' '}
            {changes.filter((change) => change.action === 'delete').length} 个文件。对话和断点不会回退。
          </AlertDialogDescription>
        </AlertDialogHeader>
        {!!conflicts && (
          <div className="max-h-48 overflow-auto text-xs text-destructive">
            检测到用户改动或快照不完整，不能回滚：
            <ul className="mt-1 list-disc pl-5">
              {preview?.plan.conflicts.map((conflict) => (
                <li key={`${conflict.path}:${conflict.reason}`} className="break-all">
                  {conflict.path} · {conflict.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        {!!changes.length && (
          <ul className="max-h-48 overflow-auto text-xs">
            {changes.map((change) => (
              <li key={change.path} className="break-all">
                {change.action === 'delete' ? '删除' : '恢复'} {change.path}
              </li>
            ))}
          </ul>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <Button variant="destructive" disabled={busy || !!conflicts || !changes.length} onClick={onApply}>
            {busy ? '处理中…' : '确认回滚'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
