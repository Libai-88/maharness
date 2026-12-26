// ui/src/components/settings/LocalEnginesSection.tsx —— 设置页「本地引擎」管理区。
import { useState } from 'react';
import { Plus } from 'lucide-react';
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
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { LocalEngineWire } from '../../generated/contracts';
import { Notice } from '../settings-common';
import LocalEngineCard from './local-engines/LocalEngineCard';
import LocalEngineForm from './local-engines/LocalEngineForm';
import { toEngineConfig } from './local-engines/local-engine-form';
import { useLocalEngineEditor } from './local-engines/useLocalEngineEditor';
import { useLocalEngines } from './local-engines/useLocalEngines';

function LocalEngineHeader({ enabled, disabled, onAdd }: { enabled: number; disabled: boolean; onAdd: () => void }) {
  return (
    <CardHeader>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="settings-form-kicker">本地 Agent Harness</p>
          <CardTitle className="flex items-center gap-2">
            <span className="settings-state-dot" data-on={enabled > 0} aria-hidden="true" />
            本地引擎
          </CardTitle>
          <CardDescription>
            把本机 CLI Agent 作为外部子代理接入（JSONL 协议）。配置只留本机，父进程密钥不会传给子进程；默认关闭，写模式需显式开启并在隔离
            worktree 中等待审批。
          </CardDescription>
        </div>
        <Button type="button" size="sm" onClick={onAdd} disabled={disabled}>
          <Plus />
          新增引擎
        </Button>
      </div>
    </CardHeader>
  );
}

function EmptyEngines({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="rounded-xl border border-dashed border-border/80 p-5 text-sm text-muted-foreground">
      还没有配置本地引擎。先添加本机可用的 CLI Agent 命令，保存后可以用「测试命令」确认 PATH 是否可达。
      <Button type="button" variant="outline" size="sm" className="mt-3" onClick={onAdd}>
        添加第一个引擎
      </Button>
    </div>
  );
}

interface EngineListProps {
  engines: LocalEngineWire[];
  busy: boolean;
  probe: ReturnType<typeof useLocalEngineEditor>['probe'];
  onToggle: (engine: LocalEngineWire, enabled: boolean) => void;
  onProbe: (engine: LocalEngineWire) => void;
  onEdit: (engine: LocalEngineWire) => void;
  onRemove: (engine: LocalEngineWire) => void;
}

function EngineList({ engines, busy, probe, onToggle, onProbe, onEdit, onRemove }: EngineListProps) {
  return (
    <>
      {engines.map((engine) => (
        <LocalEngineCard
          key={engine.id}
          engine={engine}
          busy={busy}
          probing={probe?.id === engine.id && probe.busy}
          probeResult={probe?.id === engine.id ? probe.result : undefined}
          onToggle={(checked) => onToggle(engine, checked)}
          onProbe={() => onProbe(engine)}
          onEdit={() => onEdit(engine)}
          onRemove={() => onRemove(engine)}
        />
      ))}
    </>
  );
}

function RemoveEngineDialog({
  engine,
  busy,
  onCancel,
  onConfirm,
}: {
  engine: LocalEngineWire | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={!!engine} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除本地引擎「{engine?.displayName}」？</AlertDialogTitle>
          <AlertDialogDescription>
            删除后 run_external_agent 将不再看到该引擎；本机已安装的 CLI 与外部文件不会被删除。正在运行的任务不会被打断。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>再想想</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={onConfirm}>
            删除引擎
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function LocalEnginesSection() {
  const { data, loading, busy, error, refresh, persist } = useLocalEngines();
  const editor = useLocalEngineEditor(data, persist);
  const [pendingDelete, setPendingDelete] = useState<LocalEngineWire | null>(null);
  const confirmDelete = async () => {
    if (!data || !pendingDelete) return;
    const next = data.engines.filter((engine) => engine.id !== pendingDelete.id).map(toEngineConfig);
    const ok = await persist(next, `已删除 ${pendingDelete.displayName}`);
    if (ok) setPendingDelete(null);
  };
  const engines = data?.engines ?? [];
  return (
    <>
      <Card className="settings-card settings-local-engines">
        <LocalEngineHeader enabled={data?.enabled ?? 0} disabled={loading || busy} onAdd={editor.openCreate} />
        <CardContent className="flex flex-col gap-3">
          {error && <Notice ok={false}>{error}</Notice>}
          {data?.errors.map((item) => (
            <Notice key={item} ok={false}>
              {item}
            </Notice>
          ))}
          {loading && !data && <p className="text-sm text-muted-foreground">正在读取本地引擎配置…</p>}
          {editor.editing && (
            <LocalEngineForm
              key={editor.editing.originalId ?? 'new'}
              initial={editor.editing.form}
              title={editor.editing.title}
              busy={busy}
              error={editor.formError}
              onSubmit={editor.submit}
              onCancel={editor.cancelEdit}
            />
          )}
          {data && engines.length === 0 && !editor.editing && <EmptyEngines onAdd={editor.openCreate} />}
          <EngineList
            engines={engines}
            busy={busy}
            probe={editor.probe}
            onToggle={editor.toggle}
            onProbe={(engine) => void editor.probeEngine(engine)}
            onEdit={editor.openEdit}
            onRemove={setPendingDelete}
          />
          {error && !data && (
            <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>
              重新读取
            </Button>
          )}
        </CardContent>
      </Card>
      <RemoveEngineDialog
        engine={pendingDelete}
        busy={busy}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void confirmDelete()}
      />
    </>
  );
}
