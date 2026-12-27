import { useState } from 'react';
import type { VaultEntryView } from '../../security-types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatTime } from './format';
import { RevokeSecretDialog, RotateSecretDialog } from './SecretDialogs';

export default function VaultEntryRow({
  entry,
  onRotate,
  onRevoke,
}: {
  entry: VaultEntryView;
  onRotate: (ref: string, value: string) => Promise<void>;
  onRevoke: (ref: string) => Promise<void>;
}) {
  const [rotateOpen, setRotateOpen] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-card/50 p-3">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm break-all">{entry.ref}</span>
          <Badge variant="outline">{entry.masked}</Badge>
          <Badge variant="secondary">v{entry.version}</Badge>
          {entry.rotationCount > 0 ? <Badge variant="outline">已轮换 {entry.rotationCount} 次</Badge> : null}
        </div>
        <p className="text-xs text-muted-foreground">
          创建 {formatTime(entry.createdAt)} · 更新 {formatTime(entry.updatedAt)}
          {entry.rotatedAt ? ` · 最近轮换 ${formatTime(entry.rotatedAt)}` : ''}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => setRotateOpen(true)} aria-label={`轮换 ${entry.ref}`}>
          轮换
        </Button>
        <Button size="sm" variant="outline" onClick={() => setRevokeOpen(true)} aria-label={`吊销 ${entry.ref}`}>
          吊销
        </Button>
      </div>
      <RotateSecretDialog
        open={rotateOpen}
        onOpenChange={setRotateOpen}
        secretRef={entry.ref}
        onRotate={(value) => onRotate(entry.ref, value)}
      />
      <RevokeSecretDialog open={revokeOpen} onOpenChange={setRevokeOpen} secretRef={entry.ref} onRevoke={() => onRevoke(entry.ref)} />
    </li>
  );
}
