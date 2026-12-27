export type NotifyChannelKind = 'webhook' | 'smtp' | 'im';
export type NotifyImProvider = 'feishu' | 'dingtalk' | 'wecom' | 'generic';

export interface NotifyMatcher {
  field: 'automationId' | 'severity' | 'message' | 'status';
  op: 'eq' | 'neq' | 'regex';
  value: string;
}

export interface NotifyChannel {
  id: string;
  tenantId: string;
  name: string;
  kind: NotifyChannelKind;
  enabled: boolean;
  // webhook / im 共用 url；默认严格公网 SSRF 校验，allowPrivateUrl 仅管理员显式开启
  url?: string;
  imProvider?: NotifyImProvider;
  headerName?: string;
  secretRef?: string; // Vault 引用名，绝不存明文
  hasSecret?: boolean;
  allowPrivateUrl?: boolean;
  // SMTP 专属
  host?: string;
  port?: number;
  secure?: boolean;
  startTls?: boolean;
  allowPrivateHost?: boolean;
  allowSelfSigned?: boolean;
  username?: string;
  passwordRef?: string;
  from?: string;
  to?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface NotifyQuietHours {
  enabled: boolean;
  start: string; // HH:mm（按 timeZone 本地墙钟时间）
  end: string; // HH:mm（支持跨午夜，如 22:00 -> 08:00）
  timeZone: string; // IANA 时区
  suppressCritical: boolean; // false = critical 穿透免打扰时段
}

export interface NotifyRouteRule {
  id: string;
  name: string;
  matchers: NotifyMatcher[];
  channelIds: string[];
  continue: boolean;
}

export interface NotifyPolicy {
  enabled: boolean;
  defaultChannelIds: string[];
  routes: NotifyRouteRule[];
  inhibitCritical: boolean; // 同 automationId 有活跃 critical 时抑制 warning 外部通知
  sendResolved: boolean;
  escalateAfterMinutes: number; // 0 禁用未确认自动升级
  groupIntervalMs: number; // 同渠道分组聚合窗口（0 为立即逐条发送）
  maxAttempts: number;
  retryBaseMs: number;
  timeoutMs: number;
  quietHours: NotifyQuietHours;
  updatedAt?: number;
}

export interface NotifySilence {
  id: string;
  tenantId: string;
  matchers: NotifyMatcher[];
  startsAt: number;
  endsAt: number;
  comment: string;
  createdBy: string;
  createdAt: number;
}

export type NotifyDeliveryState = 'pending' | 'delivered' | 'retrying' | 'degraded' | 'suppressed' | 'inhibited' | 'quiet_held';

export interface NotifyDelivery {
  id: string;
  tenantId: string;
  alertId: string;
  automationId: string;
  severity: string;
  channelId: string;
  channelName: string;
  kind: NotifyChannelKind;
  title: string;
  body: string;
  event: 'firing' | 'resolved' | 'escalated' | 'test';
  state: NotifyDeliveryState;
  attempts: number;
  nextAttemptAt: number;
  lastError?: string;
  note?: string;
  createdAt: number;
  updatedAt: number;
}

export interface NotifyPersistedData {
  channels: NotifyChannel[];
  policies: Record<string, NotifyPolicy>;
  silences: NotifySilence[];
  deliveries: NotifyDelivery[];
  escalatedAt: Record<string, number>;
}
