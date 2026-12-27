import { randomUUID } from 'node:crypto';
import type { AutomationAlert, AutomationAlertRepository } from '../automation-alerts';
import type { SecretVault } from '../cards/secret-vault';
import type { GuardedFetchDeps } from '../http/security';
import { auditSecurityAction } from '../http/audit-actions';
import { AutomationError } from '../automation-errors';
import {
  combineDeliveries,
  defaultNotifyPolicy,
  evaluateAlertRouting,
  formatDeliveryContent,
  isInQuietHours,
  type AlertEventKind,
} from './policy';
import { sendToChannel } from './delivery';
import { NotifyStore } from './store';
import type { NotifyChannel, NotifyDelivery, NotifyDeliveryState } from './types';

function buildDeliveryRecords(input: {
  alert: AutomationAlert;
  event: AlertEventKind;
  now: number;
  decision: ReturnType<typeof evaluateAlertRouting>;
  channels: NotifyChannel[];
  groupIntervalMs: number;
  content: { title: string; body: string };
}): NotifyDelivery[] {
  const { alert, event, now, decision, channels, groupIntervalMs, content } = input;
  const base = {
    alertId: alert.id,
    automationId: alert.automationId,
    severity: alert.severity,
    title: content.title,
    body: content.body,
    event,
    attempts: 0,
    createdAt: now,
    updatedAt: now,
  };
  if (decision.decision !== 'send' && decision.decision !== 'quiet_held') {
    return [
      {
        ...base,
        id: randomUUID(),
        tenantId: alert.tenantId,
        channelId: '',
        channelName: '（未投递）',
        kind: 'webhook' as const,
        state: (decision.decision === 'suppressed' ? 'suppressed' : 'inhibited') as NotifyDeliveryState,
        nextAttemptAt: now,
        note: decision.reason,
      },
    ];
  }
  return decision.channelIds.map((cid) => {
    const ch = channels.find((c) => c.id === cid)!;
    const waitGroup = groupIntervalMs > 0 && event === 'firing' && decision.decision !== 'quiet_held';
    return {
      ...base,
      id: randomUUID(),
      tenantId: alert.tenantId,
      channelId: ch.id,
      channelName: ch.name,
      kind: ch.kind,
      state: (decision.decision === 'quiet_held' ? 'quiet_held' : 'pending') as NotifyDeliveryState,
      nextAttemptAt: waitGroup ? now + groupIntervalMs : now,
    };
  });
}

type AuditSink = Parameters<typeof auditSecurityAction>[0];

export interface NotifyServiceOptions {
  rootDir: string;
  alerts?: AutomationAlertRepository;
  auditStore?: AuditSink;
  vault?: () => SecretVault | undefined;
  fetchDeps?: GuardedFetchDeps;
  now?: () => number;
  autoStart?: boolean;
}

export class AutomationNotifyService {
  readonly store: NotifyStore;
  private timer?: ReturnType<typeof setInterval>;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly nowFn: () => number;

  constructor(private readonly opts: NotifyServiceOptions) {
    this.store = new NotifyStore(opts.rootDir);
    this.store.vaultProvider = () => this.vault();
    this.nowFn = opts.now ?? (() => Date.now());
    if (opts.alerts?.setListener) {
      opts.alerts.setListener((alert, kind) => {
        this.enqueueAlert(alert, kind);
      });
    }
    if (opts.autoStart !== false) this.start();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flush().catch(() => undefined);
    }, 15_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.opts.alerts?.setListener?.(undefined);
  }

  private now(): number {
    return this.nowFn();
  }

  private vault(): SecretVault | undefined {
    try {
      return this.opts.vault?.();
    } catch {
      return undefined;
    }
  }

  private audit(capability: string, object: string, reason?: string): void {
    auditSecurityAction(this.opts.auditStore, { capability, object, reason });
  }

  private allTenantIds(): string[] {
    const d = this.store.read();
    return [...new Set(['default', ...d.channels.map((c) => c.tenantId), ...Object.keys(d.policies)])];
  }

  enqueueAlert(alert: AutomationAlert, event: AlertEventKind): NotifyDelivery[] {
    const now = this.now();
    const policy = this.store.getPolicy(alert.tenantId);
    const channels = this.store.listChannels(alert.tenantId);
    const decision = evaluateAlertRouting({
      alert,
      event,
      policy,
      channels,
      silences: this.store.listSilences(alert.tenantId, now),
      activeAlerts: this.opts.alerts ? this.opts.alerts.list(alert.tenantId, 'active') : [],
      now,
    });
    const list = buildDeliveryRecords({
      alert,
      event,
      now,
      decision,
      channels,
      groupIntervalMs: policy.groupIntervalMs,
      content: formatDeliveryContent(alert, event),
    });
    this.store.putDeliveries(list);
    return list;
  }

  private async deliverGroup(items: NotifyDelivery[], channel: NotifyChannel, now: number): Promise<void> {
    const policy = this.store.getPolicy(items[0]!.tenantId);
    const merged = combineDeliveries(items);
    try {
      await sendToChannel(
        {
          tenantId: items[0]!.tenantId,
          channel,
          title: merged.title,
          body: merged.body,
          event: items.length > 1 ? 'group' : items[0]!.event,
          now,
          timeoutMs: policy.timeoutMs,
        },
        { vault: this.vault(), fetchDeps: this.opts.fetchDeps },
      );
      this.store.putDeliveries(
        items.map((d) => ({ ...d, state: 'delivered' as const, attempts: d.attempts + 1, lastError: undefined, updatedAt: now })),
      );
    } catch (err) {
      const message = String((err as Error)?.message || '投递失败').slice(0, 200);
      const maxAttempts = policy.maxAttempts;
      const updated = items.map((d): NotifyDelivery => {
        const attempts = d.attempts + 1;
        const degraded = attempts >= maxAttempts;
        if (degraded) {
          this.audit(
            'automation.notify.degraded',
            `notify-channel:${channel.id}`,
            `${channel.name} 重试 ${attempts} 次失败已降级本地告警：${message}`,
          );
        }
        return {
          ...d,
          state: degraded ? ('degraded' as const) : ('retrying' as const),
          attempts,
          nextAttemptAt: now + policy.retryBaseMs * 2 ** Math.max(0, attempts - 1),
          lastError: message,
          updatedAt: now,
        };
      });
      this.store.putDeliveries(updated);
    }
  }

  private async runPending(now: number): Promise<void> {
    const open = this.store.allOpenDeliveries();
    const touched: NotifyDelivery[] = [];
    const ready: NotifyDelivery[] = [];
    for (const d of open) {
      if (d.state === 'quiet_held') {
        const policy = this.store.getPolicy(d.tenantId);
        const stillHeld = isInQuietHours(now, policy.quietHours) && (d.severity !== 'critical' || policy.quietHours.suppressCritical);
        if (stillHeld) continue;
        const resumed = { ...d, state: 'pending' as const, nextAttemptAt: now, updatedAt: now };
        touched.push(resumed);
        ready.push(resumed);
      } else if (d.nextAttemptAt <= now) {
        ready.push(d);
      }
    }
    if (touched.length) this.store.putDeliveries(touched);
    const groups = new Map<string, NotifyDelivery[]>();
    for (const d of ready) {
      const key = `${d.tenantId}::${d.channelId}`;
      groups.set(key, [...(groups.get(key) ?? []), d]);
    }
    for (const items of groups.values()) {
      const channel = this.store.getChannel(items[0]!.tenantId, items[0]!.channelId);
      if (!channel || !channel.enabled) {
        this.store.putDeliveries(items.map((d) => ({ ...d, state: 'inhibited' as const, note: '渠道已删除或停用', updatedAt: now })));
        continue;
      }
      await this.deliverGroup(items, channel, now);
    }
  }

  private runEscalations(now: number): void {
    const alertsRepo = this.opts.alerts;
    if (!alertsRepo) return;
    for (const tenantId of this.allTenantIds()) {
      const policy = this.store.getPolicy(tenantId);
      if (policy.escalateAfterMinutes <= 0) continue;
      const thresholdMs = policy.escalateAfterMinutes * 60_000;
      const candidates = alertsRepo
        .list(tenantId, 'active')
        .filter((a) => a.severity === 'warning' && a.status === 'open' && now - a.firstSeenAt >= thresholdMs);
      if (!candidates.length) continue;
      const data = this.store.read();
      for (const alert of candidates) {
        const key = `${tenantId}:${alert.id}`;
        if (data.escalatedAt[key]) continue;
        data.escalatedAt[key] = now;
        alertsRepo.escalate(tenantId, alert.id, now);
        this.audit(
          'automation.alert.escalate',
          `automation-alert:${alert.id}`,
          `未确认超过 ${policy.escalateAfterMinutes} 分钟，自动升级为 critical`,
        );
      }
      this.store.save();
    }
  }

  flush(now = this.now()): Promise<void> {
    const next = this.chain.then(async () => {
      this.runEscalations(now);
      await this.runPending(now);
    });
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private recordTest(tenantId: string, channel: NotifyChannel, ok: boolean, message: string, now: number): NotifyDelivery {
    const delivery: NotifyDelivery = {
      id: randomUUID(),
      tenantId,
      alertId: '',
      automationId: '(manual-test)',
      severity: ok ? 'info' : 'warning',
      channelId: channel.id,
      channelName: channel.name,
      kind: channel.kind,
      title: ok ? '渠道连通测试' : '渠道连通测试（失败）',
      body: ok ? '测试消息' : message,
      event: 'test',
      state: ok ? 'delivered' : 'degraded',
      attempts: 1,
      nextAttemptAt: now,
      lastError: ok ? undefined : message,
      note: ok ? undefined : '测试失败记录',
      createdAt: now,
      updatedAt: now,
    };
    this.store.putDelivery(delivery);
    return delivery;
  }

  async testChannel(tenantId: string, channelId: string): Promise<{ ok: boolean; delivery?: NotifyDelivery; error?: string }> {
    const channel = this.store.getChannel(tenantId, channelId);
    if (!channel) throw new AutomationError(404, 'NOTIFY_CHANNEL_NOT_FOUND', '通知渠道不存在');
    const now = this.now();
    try {
      await sendToChannel(
        {
          tenantId,
          channel,
          title: '[maharness 测试通知] 外部通知渠道连通验证',
          body: `渠道「${channel.name}」测试消息发送成功。\n时间：${new Date(now).toISOString()}`,
          event: 'test',
          now,
          timeoutMs: this.store.getPolicy(tenantId).timeoutMs,
        },
        { vault: this.vault(), fetchDeps: this.opts.fetchDeps },
      );
      return { ok: true, delivery: this.recordTest(tenantId, channel, true, '', now) };
    } catch (err) {
      const message = String((err as Error)?.message || '测试发送失败').slice(0, 200);
      this.recordTest(tenantId, channel, false, message, now);
      return { ok: false, error: message };
    }
  }

  async retryDelivery(tenantId: string, id: string): Promise<NotifyDelivery> {
    const existing = this.store.getDelivery(id);
    if (!existing || existing.tenantId !== tenantId) throw new AutomationError(404, 'NOTIFY_DELIVERY_NOT_FOUND', '投递记录不存在');
    const now = this.now();
    const reset: NotifyDelivery = { ...existing, state: 'pending', attempts: 0, nextAttemptAt: now, updatedAt: now };
    this.store.putDelivery(reset);
    await this.flush(now);
    return this.store.getDelivery(id) ?? reset;
  }

  defaultPolicy() {
    return defaultNotifyPolicy();
  }
}
