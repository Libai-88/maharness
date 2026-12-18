/**
 * RailConfirm.tsx —— 目录脊的删除/归档确认
 *
 * 标题、描述与按钮文案沿用旧实现（请确认 / 再想想 / 好|删除|归档），
 * 只把圆角与边框统一成工作台纸面。
 */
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

export interface RailConfirmState {
  text: string;
  okText?: string;
  danger?: boolean;
  onOk: () => void;
}

export default function RailConfirm({ state, onClose }: { state: RailConfirmState | null; onClose: () => void }) {
  return (
    <AlertDialog
      open={!!state}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent className="ms-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>请确认</AlertDialogTitle>
          <AlertDialogDescription className="leading-6">{state?.text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>再想想</AlertDialogCancel>
          <AlertDialogAction
            variant={state?.danger ? 'destructive' : 'default'}
            onClick={() => {
              state?.onOk();
              onClose();
            }}
          >
            {state?.okText ?? '好'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
