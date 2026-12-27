import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
import { Input } from '@/components/ui/input';

function useSecretAction(action: () => Promise<void>, onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await action();
      onDone();
    } catch {
      /* 失败原因由上层 toast 展示，保留对话框供重试 */
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

export function RotateSecretDialog({
  open,
  onOpenChange,
  secretRef,
  onRotate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  secretRef: string;
  onRotate: (value: string) => Promise<void>;
}) {
  const [value, setValue] = useState('');
  const done = () => {
    setValue('');
    onOpenChange(false);
  };
  const { busy, run } = useSecretAction(() => onRotate(value), done);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="vault-rotate-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>轮换密钥 · {secretRef}</DialogTitle>
          <DialogDescription>
            新值只加密写入本机保管库，不会回显在界面、日志或审计中；旧值立即失效。版本号与轮换次数会递增。
          </DialogDescription>
        </DialogHeader>
        <Input
          aria-label="新的密钥值"
          type="password"
          autoComplete="new-password"
          placeholder="粘贴或输入新的密钥值"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void run();
          }}
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            取消
          </Button>
          <Button onClick={() => void run()} disabled={busy || !value.trim()}>
            {busy ? '轮换中…' : '确认轮换'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RevokeSecretDialog({
  open,
  onOpenChange,
  secretRef,
  onRevoke,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  secretRef: string;
  onRevoke: () => Promise<void>;
}) {
  const { busy, run } = useSecretAction(onRevoke, () => onOpenChange(false));
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>吊销密钥引用 {secretRef}？</AlertDialogTitle>
          <AlertDialogDescription>
            吊销后该引用会从本机保管库中删除，依赖它的卡片、编码会话或工具将无法再读取密钥；操作会写入授权审计，无法撤销。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction disabled={busy} onClick={() => void run()}>
            {busy ? '吊销中…' : '确认吊销'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
