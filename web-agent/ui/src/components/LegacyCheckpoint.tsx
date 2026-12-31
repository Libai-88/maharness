import { useEffect, useState } from 'react';
import { api } from '../api';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { ScrollArea } from '@/components/ui/scroll-area';
import './run-sheet/run-sheet-theme.css';

interface LegacyRecord {
  exists: boolean;
  legacy?: boolean;
  turn: number;
  objective?: string;
  history?: unknown[];
}

function LegacyHistoryJson({ history }: { history?: unknown[] }) {
  return (
    /* biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动历史区需要键盘聚焦才能滚动 */
    <pre tabIndex={0} className="rd-pre max-h-80 overflow-auto whitespace-pre-wrap break-all text-xs">
      {JSON.stringify(history ?? [], null, 2)}
    </pre>
  );
}

function LegacyContinueBody({
  record,
  message,
  setMessage,
  confirmed,
  setConfirmed,
  disabled,
  onSubmit,
}: {
  record: LegacyRecord;
  message: string;
  setMessage: (value: string) => void;
  confirmed: boolean;
  setConfirmed: (value: boolean) => void;
  disabled: boolean;
  onSubmit: () => void;
}) {
  return (
    <div className="flex flex-col gap-4 p-4">
      <LegacyHistoryJson history={record.history} />
      <Field>
        <FieldLabel htmlFor="legacy-objective">续接目标</FieldLabel>
        <Textarea id="legacy-objective" value={message} onChange={(event) => setMessage(event.target.value)} />
      </Field>
      <Field orientation="horizontal">
        <Checkbox id="legacy-effects" checked={confirmed} onCheckedChange={(value) => setConfirmed(value === true)} />
        <FieldLabel htmlFor="legacy-effects">我已核对先前操作及其实际结果</FieldLabel>
      </Field>
      <Button className="rd-legacy-go" disabled={disabled || !confirmed || !message.trim()} onClick={onSubmit}>
        作为新任务继续
      </Button>
    </div>
  );
}

function useLegacyRecord(sessionId: string | undefined) {
  const [record, setRecord] = useState<LegacyRecord>();
  useEffect(() => {
    let disposed = false;
    if (sessionId) {
      void api<LegacyRecord>(`/api/sessions/${sessionId}/checkpoint`)
        .then((value) => {
          if (!disposed) setRecord(value);
        })
        .catch(() => undefined);
    }
    return () => {
      disposed = true;
    };
  }, [sessionId]);
  return [record, setRecord] as const;
}

export default function LegacyCheckpoint({
  sessionId,
  disabled,
  onSend,
}: {
  sessionId?: string;
  disabled: boolean;
  onSend: (message: string) => void;
}) {
  const [record, setRecord] = useLegacyRecord(sessionId);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    setRecord(undefined);
    setOpen(false);
    setConfirmed(false);
    setMessage('');
  }, [sessionId, setRecord]);
  useEffect(() => {
    if (record) setMessage(record.objective ?? '');
  }, [record]);
  if (!record?.exists || record.legacy === false) return null;
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="outline" size="sm" className="rd-legacy-trigger">
          查看历史断点
        </Button>
      </SheetTrigger>
      <SheetContent className="rd-sheet rd-legacy gap-0 sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>历史断点</SheetTitle>
          <SheetDescription>
            旧运行记录保留至第 {record.turn + 1} 轮。核对已发生的文件和外部操作后，可用明确目标发起新任务。
          </SheetDescription>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1">
          <LegacyContinueBody
            record={record}
            message={message}
            setMessage={setMessage}
            confirmed={confirmed}
            setConfirmed={setConfirmed}
            disabled={disabled}
            onSubmit={() => {
              onSend(message.trim());
              setOpen(false);
            }}
          />
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
