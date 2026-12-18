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
  confirm: { text: string; onOk: () => void } | null;
  onClose: () => void;
}

export default function SkillsConfirmDialog({ confirm, onClose }: Props) {
  return (
    <AlertDialog
      open={confirm !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent className="skills-hub skills-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle className="skills-confirm-title">请确认</AlertDialogTitle>
          <AlertDialogDescription className="skills-confirm-desc">{confirm?.text ?? ''}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="skills-confirm-cancel">再想想</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            className="skills-confirm-action"
            onClick={() => {
              confirm?.onOk();
              onClose();
            }}
          >
            卸载
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
