import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import MaterialViewer from '../../components/MaterialViewer';
import type { Material } from '../../material-api';

export function LegacyDialog({
  legacy,
  busy,
  onClose,
  onImport,
}: {
  legacy?: { id: string; title: string; status: string }[];
  busy: boolean;
  onClose: () => void;
  onImport: (id: string) => void;
}) {
  return (
    <Dialog open={legacy !== undefined} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85dvh] overflow-auto">
        <DialogHeader>
          <DialogTitle>历史清单</DialogTitle>
        </DialogHeader>
        <Button variant="outline" onClick={() => (location.href = '/todo.html?history=1')}>
          打开历史看板与执行清单
        </Button>
        {legacy?.map((card) => (
          <div key={card.id} className="flex items-center justify-between gap-2">
            <span>
              {card.title} · {card.status}
            </span>
            <Button size="sm" disabled={busy} onClick={() => onImport(card.id)}>
              转入个人事项
            </Button>
          </div>
        ))}
      </DialogContent>
    </Dialog>
  );
}

export function PreviewDialog({ viewing, onClose }: { viewing?: Material; onClose: () => void }) {
  return (
    <Dialog open={!!viewing} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="flex h-[90dvh] max-w-5xl flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{viewing?.name ?? '文件预览'}</DialogTitle>
        </DialogHeader>
        {viewing && <MaterialViewer material={viewing} />}
      </DialogContent>
    </Dialog>
  );
}
