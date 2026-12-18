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

interface Props {
  open: boolean;
  clearing: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

export default function ClearCacheDialog({ open, clearing, onOpenChange, onConfirm }: Props) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="stats-hub stats-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle className="stats-confirm-title">清理本租户缓存？</AlertDialogTitle>
          <AlertDialogDescription className="stats-confirm-desc">
            <span>清理当前租户的 L1/L2 缓存？正在运行的任务可能重复计算一次。</span>
            <span className="stats-confirm-boundary">只影响当前租户的 L1 / L2 缓存；不会删除会话、运行记录与已保存配置。</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>再想想</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={clearing} onClick={onConfirm}>
            清理缓存
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
