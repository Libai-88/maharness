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
import './run-sheet/run-sheet-theme.css';

const CONFLICT_LABELS: Record<string, string> = {
  'manual-change': '文件与预期基线不一致',
  'manual-drift': '文件在轮次之间被改动',
  'missing-snapshot': '快照不完整',
  'path-unsafe': '路径不允许回滚',
  'not-a-file': '目标不是普通文件',
  'merge-conflict': '用户改动与回滚内容重叠',
  'merge-unavailable': '缺少可合并的基线内容',
};

type RewindChange = RunFileRewind['plan']['changes'][number];

function changeAction(change: RewindChange): 'delete' | 'merge' | 'restore' {
  if (change.action === 'delete') return 'delete';
  return change.mode === 'merge' ? 'merge' : 'restore';
}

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
  const restored = changes.filter((change) => change.action === 'restore').length;
  const merged = changes.filter((change) => change.mode === 'merge').length;
  return (
    <AlertDialog open={!!preview} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent className="rd-sheet rd-rewind">
        <AlertDialogHeader>
          <AlertDialogTitle>回滚第 {preview ? preview.plan.turn + 1 : 0} 轮之前的文件？</AlertDialogTitle>
          <AlertDialogDescription>
            将恢复 {restored} 个文件{merged ? `（其中 ${merged} 个会保留你的改动按行合并）` : ''}，删除{' '}
            {changes.filter((change) => change.action === 'delete').length} 个文件。对话和断点不会回退。
          </AlertDialogDescription>
        </AlertDialogHeader>
        {!!conflicts && (
          <div className="rd-conflicts max-h-48 overflow-auto text-xs text-destructive">
            检测到用户改动或快照不完整，不能回滚：
            <ul className="mt-1 list-disc pl-5">
              {preview?.plan.conflicts.map((conflict) => (
                <li key={`${conflict.path}:${conflict.reason}`} className="break-all">
                  {conflict.path} · {CONFLICT_LABELS[conflict.reason] ?? conflict.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        {!!changes.length && (
          <ul className="rd-changes max-h-48 overflow-auto text-xs">
            {changes.map((change) => (
              <li key={change.path} className="break-all" data-action={changeAction(change)}>
                {change.action === 'delete' ? '删除' : change.mode === 'merge' ? '合并恢复' : '恢复'} {change.path}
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
