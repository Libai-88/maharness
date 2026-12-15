import { useState } from 'react';
import { Check as IconCheck, ShieldAlert as IconShield } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  FULL_ACCESS_WARNING,
  acceptFullAccessRisk,
  fullAccessRiskAccepted,
  readAgentMode,
  writeAgentMode,
  type AgentMode,
} from '../../harness-profile';

const LABELS: Record<AgentMode, string> = { minimal: '极简', standard: '标准', full: '完全访问' };

function FullAccessPanel(props: { ack: boolean; onAck: (value: boolean) => void; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="flex flex-col gap-3" data-testid="full-access-warning">
      <p className="text-sm font-medium text-destructive">完全访问（无边界）</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{FULL_ACCESS_WARNING}</p>
      <label className="flex items-start gap-2 text-xs">
        <input type="checkbox" checked={props.ack} onChange={(event) => props.onAck(event.target.checked)} className="mt-0.5" />
        <span>我已阅读并承担全部责任，且已备份重要数据。</span>
      </label>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>
          取消
        </Button>
        <Button type="button" variant="destructive" size="sm" disabled={!props.ack} onClick={props.onConfirm}>
          开启完全访问
        </Button>
      </div>
    </div>
  );
}

function ModeList(props: { mode: AgentMode; onChoose: (mode: AgentMode) => void }) {
  return (
    <div className="flex flex-col gap-1">
      {(['minimal', 'standard', 'full'] as AgentMode[]).map((item) => (
        <Button
          key={item}
          type="button"
          variant={item === props.mode ? 'secondary' : 'ghost'}
          className="justify-start"
          onClick={() => props.onChoose(item)}
        >
          {LABELS[item]}
          {item === props.mode && <IconCheck className="ml-auto" />}
        </Button>
      ))}
      <p className="px-2 pt-1 text-[11px] text-muted-foreground">只影响之后新建的任务；当前任务保持创建时的模式。</p>
    </div>
  );
}

export function AgentModeControl() {
  const [mode, setMode] = useState<AgentMode>(() => readAgentMode());
  const [open, setOpen] = useState(false);
  const [pendingFull, setPendingFull] = useState(false);
  const [ack, setAck] = useState(() => fullAccessRiskAccepted());
  const choose = (next: AgentMode) => {
    if (next === 'full' && !fullAccessRiskAccepted()) {
      setPendingFull(true);
      setAck(false);
      return;
    }
    if (next === 'full') setPendingFull(true);
    writeAgentMode(next);
    setMode(next);
    toast.success(`新任务将使用${LABELS[next]}模式`);
    setOpen(false);
  };
  const confirmFull = () => {
    if (!ack) return;
    acceptFullAccessRisk(true);
    writeAgentMode('full');
    setMode('full');
    setPendingFull(false);
    setOpen(false);
    toast.warning('完全访问已开启：之后的新任务将关闭 harness 层边界');
  };
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (!value) setPendingFull(false);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={mode === 'full' ? 'destructive' : 'ghost'}
          size="sm"
          aria-label={`切换 Agent 模式，当前${LABELS[mode]}`}
          title="Agent 模式：只影响之后新建的任务"
          className="gap-1.5 rounded-md px-2.5 text-[13px]"
        >
          <IconShield />
          {LABELS[mode]}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-80 p-3">
        {pendingFull ? (
          <FullAccessPanel ack={ack} onAck={setAck} onCancel={() => setPendingFull(false)} onConfirm={confirmFull} />
        ) : (
          <ModeList mode={mode} onChoose={choose} />
        )}
      </PopoverContent>
    </Popover>
  );
}
