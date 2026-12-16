import { useState } from 'react';
import { toast } from 'sonner';
import { Square as IconStop } from 'lucide-react';
import { runsApi, type RunInfo } from '../../run-api';
import { Button } from '@/components/ui/button';
import { InputGroupButton } from '@/components/ui/input-group';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

function StopRunOptions({
  run,
  busy,
  canPause,
  onPause,
  onCancel,
}: {
  run?: RunInfo | null;
  busy: 'pause' | 'cancel' | null;
  canPause: boolean;
  onPause: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="min-w-0">
        <p className="text-[13px] font-medium">怎么停止当前任务？</p>
        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{run?.objective || '正在运行的任务'}</p>
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="justify-start"
            disabled={busy !== null || !canPause}
            onClick={onPause}
          >
            {busy === 'pause' ? '正在暂停…' : '暂停任务'}
          </Button>
          <span className="text-[11px] text-muted-foreground">保留已完成的进度，稍后可以继续</span>
        </div>
        <div className="flex flex-col gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="justify-start text-destructive hover:text-destructive"
            disabled={busy !== null}
            onClick={onCancel}
          >
            取消任务
          </Button>
          <span className="text-[11px] text-muted-foreground">立即结束本轮，之后可以重新发起任务</span>
        </div>
      </div>
    </div>
  );
}

export default function StopRunMenu({ run, onChanged, onStop }: { run?: RunInfo | null; onChanged: () => void; onStop: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'pause' | 'cancel' | null>(null);
  const canPause = run?.status === 'running' || run?.status === 'waiting_approval';

  const pause = async () => {
    if (!run || !canPause) return;
    setBusy('pause');
    try {
      await runsApi.pause(run.id);
      onChanged();
      setOpen(false);
      toast.success('任务已暂停，可随时继续');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <InputGroupButton
          type="button"
          variant="destructive"
          size="icon-sm"
          data-testid="stop-run-btn"
          aria-label="停止运行"
          title="停止运行"
          disabled={busy !== null}
        >
          <IconStop />
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent data-testid="stop-run-menu" side="top" align="end" className="w-72 p-3">
        <StopRunOptions
          run={run}
          busy={busy}
          canPause={canPause}
          onPause={() => void pause()}
          onCancel={() => {
            setOpen(false);
            onStop();
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
