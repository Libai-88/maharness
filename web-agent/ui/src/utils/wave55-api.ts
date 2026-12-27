// ui/src/utils/wave55-api.ts —— Wave 5.5 API 客户端（自动化外部通知/告警路由 + 工作台提醒/归档/模板/批量依赖）。
import { api } from '../http';

export type NotifyChannelKind = 'webhook' | 'smtp' | 'im';

export interface NotifyChannel {
  id: string;
  name: string;
  kind: NotifyChannelKind;
  enabled: boolean;
  url?: string;
  allowPrivateUrl?: boolean;
  imProvider?: 'feishu' | 'dingtalk' | 'wecom' | 'generic';
  headerName?: string;
  hasSecret?: boolean;
  secretRef?: string;
  host?: string;
  port?: number;
  secure?: boolean;
  startTls?: boolean;
  allowPrivateHost?: boolean;
  username?: string;
  passwordRef?: string;
  from?: string;
  to?: string[];
}

export interface NotifyPolicy {
  enabled: boolean;
  defaultChannelIds: string[];
  inhibitCritical: boolean;
  sendResolved: boolean;
  escalateAfterMinutes: number;
  groupIntervalMs: number;
  maxAttempts: number;
  retryBaseMs: number;
  timeoutMs: number;
  quietHours: { enabled: boolean; start: string; end: string; timeZone: string; suppressCritical: boolean };
}

export interface NotifySilence {
  id: string;
  comment: string;
  startsAt: number;
  endsAt: number;
  status: 'pending' | 'active' | 'expired';
  matchers: Array<{ field: string; op: string; value: string }>;
}

export interface NotifyDelivery {
  id: string;
  channelId: string;
  channelName: string;
  kind: NotifyChannelKind;
  title: string;
  state: 'pending' | 'quiet_held' | 'retrying' | 'delivered' | 'suppressed' | 'inhibited' | 'degraded';
  severity: string;
  event: string;
  attempts: number;
  nextAttemptAt: number;
  lastError?: string;
  note?: string;
  updatedAt: number;
}

export const notifyApi = {
  channels: () => api<{ channels: NotifyChannel[] }>('/api/automations/notify/channels'),
  saveChannel: (body: Record<string, unknown>) =>
    api<{ channel: NotifyChannel }>('/api/automations/notify/channels', { method: 'POST', body: JSON.stringify(body) }),
  deleteChannel: (id: string) => api<{ ok: boolean }>(`/api/automations/notify/channels/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testChannel: (id: string) =>
    api<{ ok: boolean; error?: string }>(`/api/automations/notify/channels/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: '{}',
    }),
  policy: () => api<{ policy: NotifyPolicy }>('/api/automations/notify/policy'),
  savePolicy: (body: Partial<NotifyPolicy>) =>
    api<{ policy: NotifyPolicy }>('/api/automations/notify/policy', { method: 'PUT', body: JSON.stringify(body) }),
  silences: () => api<{ silences: NotifySilence[] }>('/api/automations/notify/silences'),
  addSilence: (body: Record<string, unknown>) =>
    api<{ silence: NotifySilence }>('/api/automations/notify/silences', { method: 'POST', body: JSON.stringify(body) }),
  deleteSilence: (id: string) => api<{ ok: boolean }>(`/api/automations/notify/silences/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deliveries: () => api<{ deliveries: NotifyDelivery[] }>('/api/automations/notify/deliveries'),
  retryDelivery: (id: string) =>
    api<{ delivery: NotifyDelivery }>(`/api/automations/notify/deliveries/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      body: '{}',
    }),
};

export interface DueReminderRow {
  item: { id: string; title: string; due?: string; dueTime?: string };
  dueAt: number;
  overdueMinutes: number;
  level: 'info' | 'warning' | 'critical';
  state: 'dueSoon' | 'overdue';
}

export interface ItemTemplate {
  id: string;
  name: string;
  timeZone: string;
  tasks: Array<{ title: string; offsetDays: number; prio?: number; dueTime?: string; relativeBlockers: number[] }>;
}

export const workbenchGovApi = {
  reminders: (timeZone: string) =>
    api<{ items: DueReminderRow[]; counts: { total: number; overdue: number; critical: number; dueSoon: number } }>(
      `/api/workbench/reminders?timeZone=${encodeURIComponent(timeZone)}`,
    ),
  snooze: (itemId: string, minutes: number) =>
    api<{ snoozeUntil: number }>('/api/workbench/reminders/snooze', { method: 'POST', body: JSON.stringify({ itemId, minutes }) }),
  archiveProject: (projectId: string, archiveItems: boolean) =>
    api<{ archivedCount: number }>(`/api/items/projects/${encodeURIComponent(projectId)}/archive`, {
      method: 'POST',
      body: JSON.stringify({ archiveItems }),
    }),
  batchItems: (updates: Array<Record<string, unknown>>) =>
    api<{ count: number }>('/api/items/batch', { method: 'POST', body: JSON.stringify({ updates }) }),
  templates: () => api<{ templates: ItemTemplate[] }>('/api/workbench/templates'),
  createTemplateFromItems: (name: string, itemIds: string[], timeZone: string) =>
    api<{ template: ItemTemplate }>('/api/workbench/templates/from-items', {
      method: 'POST',
      body: JSON.stringify({ name, itemIds, timeZone }),
    }),
  applyTemplate: (id: string, baseDate?: string) =>
    api<{ items: Array<{ id: string }> }>(`/api/workbench/templates/${encodeURIComponent(id)}/apply`, {
      method: 'POST',
      body: JSON.stringify(baseDate ? { baseDate } : {}),
    }),
};

export const DELIVERY_STATE_LABEL: Record<NotifyDelivery['state'], string> = {
  pending: '待发送',
  quiet_held: '免打扰挂起',
  retrying: '重试退避中',
  delivered: '已送达',
  suppressed: '静默抑制',
  inhibited: '关联抑制',
  degraded: '降级待重发',
};
