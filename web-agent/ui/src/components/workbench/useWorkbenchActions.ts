import { toast } from 'sonner';
import { api } from '../../api';
import { automationApi } from '../../automation-api';
import type { AutomationDeliveryViewWire } from '../../generated/contracts';
import { workbenchApi, type WorkbenchItem } from '../../workbench-api';

interface Options {
  load: () => Promise<void>;
  setBusy: (value: string | null) => void;
  onSession: (id: string) => void;
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

export function useWorkbenchActions({ load, setBusy, onSession }: Options) {
  const execute = async (item: WorkbenchItem) => {
    setBusy(item.id);
    try {
      onSession((await workbenchApi.execute(item)).sessionId);
    } catch (reason) {
      toast.error(messageOf(reason));
    } finally {
      setBusy(null);
    }
  };

  const complete = async (item: WorkbenchItem) => {
    setBusy(item.id);
    try {
      await api(`/api/items/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ revision: item.revision, lifecycle: 'done' }),
      });
      await load();
      toast.success('已完成一件');
    } catch (reason) {
      toast.error(messageOf(reason));
    } finally {
      setBusy(null);
    }
  };

  const confirmAutomation = async (id: string, revision: number) => {
    setBusy(id);
    try {
      await automationApi.confirm(id, revision);
      await load();
      toast.success('自动化已确认');
    } catch (reason) {
      toast.error(messageOf(reason));
    } finally {
      setBusy(null);
    }
  };

  const markDeliveryRead = async (item: AutomationDeliveryViewWire) => {
    setBusy(item.id);
    try {
      await automationApi.markDeliveryRead(item.automationId, item.id);
      await load();
      toast.success('已标为已读');
    } catch (reason) {
      toast.error(messageOf(reason));
    } finally {
      setBusy(null);
    }
  };

  return { execute, complete, confirmAutomation, markDeliveryRead };
}
