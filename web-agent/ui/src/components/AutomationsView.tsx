import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { automationApi, type Automation, type AutomationCreateInput, type AutomationOccurrence } from '../automation-api';
import { groupOccurrences, orderAutomations } from '../automation-view';
import { buildTrigger, emptyDraft, missingFormFields, toForm, type AutomationDraft, type AutomationTemplate } from '../automation-form';
import AutomationDraftPanel from './automations/AutomationDraftPanel';
import AutomationSchedule from './automations/AutomationSchedule';
import AutomationsHeader from './automations/AutomationsHeader';
import AutomationsLoading from './automations/AutomationsLoading';
import { Button } from './ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty';
import { ScrollArea } from './ui/scroll-area';

export default function AutomationsView({ onSession }: { onSession: (id: string) => void }) {
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [occurrences, setOccurrences] = useState<AutomationOccurrence[]>([]);
  const [error, setError] = useState('');
  const [form, setForm] = useState<AutomationDraft>(emptyDraft);
  const [editing, setEditing] = useState<Automation | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const value = await automationApi.list();
      setAutomations(value.automations);
      setOccurrences(value.occurrences);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const ordered = useMemo(() => orderAutomations(automations), [automations]);
  const recent = useMemo(() => groupOccurrences(occurrences), [occurrences]);
  const missing = missingFormFields(form);

  const focusDraft = useCallback(() => {
    const input = document.getElementById('automation-name');
    input?.scrollIntoView({ block: 'nearest' });
    if (input instanceof HTMLInputElement) input.focus({ preventScroll: true });
  }, []);

  const save = async () => {
    setBusy('save');
    try {
      const input: AutomationCreateInput = {
        name: form.name.trim(),
        prompt: form.prompt.trim(),
        trigger: buildTrigger(form),
      };
      if (!input.name || !input.prompt) throw new Error('请填写名称和要执行的任务');
      if (editing) await automationApi.update(editing.id, editing.revision, input);
      else await automationApi.create(input);
      setForm(emptyDraft());
      setEditing(null);
      await load();
      toast.success(editing ? '自动化已更新，请检查确认状态' : '自动化已保存');
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const action = async (id: string, run: () => Promise<unknown>, message: string) => {
    setBusy(id);
    try {
      await run();
      await load();
      toast.success(message);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const startEdit = (item: Automation) => {
    setEditing(item);
    setForm(toForm(item));
    window.requestAnimationFrame(focusDraft);
  };

  const cancelEdit = () => {
    setEditing(null);
    setForm(emptyDraft());
  };

  const pickTemplate = (template: AutomationTemplate) => {
    setEditing(null);
    setForm({ ...emptyDraft(), ...template.patch });
    window.requestAnimationFrame(focusDraft);
  };

  const stopRun = (item: Automation, occurrence: AutomationOccurrence) => {
    const runId = occurrence.runId;
    if (!runId) return;
    void action(`${item.id}:${runId}`, () => automationApi.cancelRun(item.id, runId), '已请求停止本次运行');
  };

  if (!loaded) {
    return (
      <ScrollArea className="min-h-0 flex-1">
        <AutomationsLoading />
      </ScrollArea>
    );
  }

  if (error) {
    return (
      <ScrollArea className="min-h-0 flex-1">
        <div data-testid="automations-error" className="flex min-h-full items-center justify-center p-5">
          <Empty className="flex-1">
            <EmptyHeader>
              <AlertCircle />
              <EmptyTitle>自动化暂时不可用</EmptyTitle>
              <EmptyDescription>{error}</EmptyDescription>
            </EmptyHeader>
            <Button variant="outline" onClick={() => void load()}>
              <RefreshCw data-icon="inline-start" />
              重试
            </Button>
          </Empty>
        </div>
      </ScrollArea>
    );
  }

  return (
    <ScrollArea className="min-h-0 flex-1">
      <main data-testid="automations-view" className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-5 md:p-8">
        <AutomationsHeader automations={automations} onRefresh={() => void load()} onNewDraft={focusDraft} />
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)] xl:items-start">
          <AutomationSchedule
            automations={ordered}
            occurrences={recent}
            editingId={editing?.id ?? null}
            busy={busy}
            onPickTemplate={pickTemplate}
            onConfirm={(item) => void action(item.id, () => automationApi.confirm(item.id, item.revision), '自动化已确认')}
            onRun={(item) => void action(item.id, () => automationApi.run(item.id, item.revision), '已创建运行')}
            onPause={(item) => void action(item.id, () => automationApi.pause(item.id, item.revision), '已暂停')}
            onResume={(item) => void action(item.id, () => automationApi.resume(item.id, item.revision), '已恢复')}
            onEdit={startEdit}
            onCancel={(item) => void action(item.id, () => automationApi.cancel(item.id, item.revision), '已取消')}
            onOpenSession={onSession}
            onStopRun={stopRun}
          />
          <AutomationDraftPanel
            form={form}
            editing={editing}
            saving={busy === 'save'}
            missing={missing}
            onChange={setForm}
            onSave={() => void save()}
            onCancelEdit={cancelEdit}
          />
        </div>
      </main>
    </ScrollArea>
  );
}
