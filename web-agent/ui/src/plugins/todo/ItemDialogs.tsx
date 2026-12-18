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
      <DialogContent className="todo-hub todo-dialog todo-dialog--legacy max-h-[85dvh] overflow-auto">
        <DialogHeader>
          <p className="todo-dialog-eyebrow" aria-hidden="true">
            旧页签
          </p>
          <DialogTitle>历史清单</DialogTitle>
        </DialogHeader>
        <Button variant="outline" className="todo-legacy-open" onClick={() => (location.href = '/todo.html?history=1')}>
          打开历史看板与执行清单
        </Button>
        {legacy && legacy.length > 0 && (
          <div className="todo-legacy-list">
            {legacy.map((card) => (
              <div key={card.id} className="todo-legacy-row">
                <span className="todo-legacy-title">
                  {card.title} · {card.status}
                </span>
                <Button size="sm" className="todo-action todo-action--primary" disabled={busy} onClick={() => onImport(card.id)}>
                  转入个人事项
                </Button>
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function PreviewDialog({ viewing, onClose }: { viewing?: Material; onClose: () => void }) {
  return (
    <Dialog open={!!viewing} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="todo-hub todo-dialog todo-dialog--preview flex h-[90dvh] max-w-5xl flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{viewing?.name ?? '文件预览'}</DialogTitle>
        </DialogHeader>
        {viewing && <MaterialViewer material={viewing} />}
      </DialogContent>
    </Dialog>
  );
}
