import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { automationApi, type Automation, type AutomationOccurrence } from '../../automation-api';
import type { AutomationAlert, AutomationAlertCounts, AutomationAlertPolicy } from '../../automation-alerts-types';

const EMPTY_COUNTS: AutomationAlertCounts = { open: 0, acknowledged: 0, resolved: 0, active: 0, total: 0 };
const DEFAULT_POLICY: AutomationAlertPolicy = { criticalThreshold: 3 };

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function useListData() {
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [occurrences, setOccurrences] = useState<AutomationOccurrence[]>([]);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const loadList = useCallback(async () => {
    try {
      const value = await automationApi.list();
      setAutomations(value.automations);
      setOccurrences(value.occurrences);
      setError('');
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setLoaded(true);
    }
  }, []);
  return { automations, occurrences, error, loaded, loadList };
}

function useAlertData() {
  const [alerts, setAlerts] = useState<AutomationAlert[]>([]);
  const [counts, setCounts] = useState<AutomationAlertCounts>(EMPTY_COUNTS);
  const [policy, setPolicy] = useState<AutomationAlertPolicy>(DEFAULT_POLICY);
  const [alertsError, setAlertsError] = useState('');
  const loadAlerts = useCallback(async () => {
    try {
      const value = await automationApi.listAlerts('all');
      setAlerts(Array.isArray(value.alerts) ? value.alerts : []);
      setCounts(value.counts ?? EMPTY_COUNTS);
      setPolicy(value.policy ?? DEFAULT_POLICY);
      setAlertsError('');
    } catch (reason) {
      setAlertsError(messageOf(reason));
    }
  }, []);
  return { alerts, counts, policy, alertsError, loadAlerts };
}

function useAutomationAction(load: () => Promise<void>) {
  const [busy, setBusy] = useState<string | null>(null);
  const action = useCallback(
    async (id: string, run: () => Promise<unknown>, message: string) => {
      setBusy(id);
      try {
        await run();
        await load();
        toast.success(message);
        return true;
      } catch (reason) {
        toast.error(messageOf(reason));
        return false;
      } finally {
        setBusy(null);
      }
    },
    [load],
  );
  return { busy, action, setBusy };
}

function useAlertActions(action: (id: string, run: () => Promise<unknown>, message: string) => Promise<boolean>) {
  const ackAlert = useCallback((id: string) => action(`alert:${id}`, () => automationApi.ackAlert(id), '告警已确认'), [action]);
  const resolveAlert = useCallback(
    (id: string, note?: string) => action(`alert:${id}`, () => automationApi.resolveAlert(id, note), '告警已标记解决'),
    [action],
  );
  const saveAlertPolicy = useCallback(
    (criticalThreshold: number) => action('alert-policy', () => automationApi.updateAlertPolicy(criticalThreshold), '告警策略已更新'),
    [action],
  );
  return { ackAlert, resolveAlert, saveAlertPolicy };
}

export function useAutomationsAdmin() {
  const list = useListData();
  const alertData = useAlertData();
  const { loadList } = list;
  const { loadAlerts } = alertData;
  const load = useCallback(async () => {
    await Promise.all([loadList(), loadAlerts()]);
  }, [loadList, loadAlerts]);
  useEffect(() => {
    void load();
  }, [load]);
  const runner = useAutomationAction(load);
  const alertActions = useAlertActions(runner.action);
  return {
    automations: list.automations,
    occurrences: list.occurrences,
    error: list.error,
    loaded: list.loaded,
    alerts: alertData.alerts,
    alertCounts: alertData.counts,
    alertPolicy: alertData.policy,
    alertsError: alertData.alertsError,
    busy: runner.busy,
    load,
    action: runner.action,
    setBusy: runner.setBusy,
    ...alertActions,
  };
}

export type AutomationsAdminState = ReturnType<typeof useAutomationsAdmin>;
