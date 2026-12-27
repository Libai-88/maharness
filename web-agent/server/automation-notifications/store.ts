import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SecretVault } from '../cards/secret-vault';
import { AutomationError } from '../automation-errors';
import { NOTIFY_LIMITS, defaultNotifyPolicy, sanitizeMatchers, sanitizePolicyInput, silenceState } from './policy';
import type { NotifyChannel, NotifyDelivery, NotifyDeliveryState, NotifyPersistedData, NotifyPolicy, NotifySilence } from './types';

function pick<T>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}

function emptyData(): NotifyPersistedData {
  return { channels: [], policies: {}, silences: [], deliveries: [], escalatedAt: {} };
}

function atomicWriteJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function assertHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 2048) throw new AutomationError(400, 'INVALID_CHANNEL', '通知 URL 无效');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new AutomationError(400, 'INVALID_CHANNEL', '通知 URL 格式无效');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new AutomationError(400, 'INVALID_CHANNEL', '通知 URL 仅支持 http/https');
  return raw;
}

function sanitizeEmail(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!/^[^@\s<>]{1,64}@[^@\s<>]{1,190}\.[^@\s<>]{2,24}$/.test(s)) {
    throw new AutomationError(400, 'INVALID_CHANNEL', `邮箱地址无效：${s.slice(0, 40)}`);
  }
  return s;
}

function boolOf(value: unknown): boolean {
  return Boolean(value);
}

function strOf(value: unknown): string {
  return String(value ?? '').trim();
}

function smtpFields(input: Record<string, unknown>, existing: NotifyChannel | undefined, id: string) {
  const host = strOf(pick(input.host, existing?.host));
  if (!/^[a-zA-Z0-9.:-]{1,253}$/.test(host)) throw new AutomationError(400, 'INVALID_CHANNEL', 'SMTP 主机名无效');
  const port = Number(pick(input.port, pick(existing?.port, 587)));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AutomationError(400, 'INVALID_CHANNEL', 'SMTP 端口须为 1-65535');
  const from = sanitizeEmail(pick(input.from, existing?.from));
  const rawTo = pick(input.to, pick(existing?.to, []));
  const to = (Array.isArray(rawTo) ? rawTo : String(rawTo).split(',')).map(sanitizeEmail).slice(0, 20);
  const passwordRef = strOf(pick(input.passwordRef, pick(existing?.passwordRef, `notify-smtp-${id}`)));
  return {
    host,
    port,
    secure: boolOf(pick(input.secure, pick(existing?.secure, false))),
    startTls: boolOf(pick(input.startTls, pick(existing?.startTls, true))),
    allowPrivateHost: boolOf(pick(input.allowPrivateHost, existing?.allowPrivateHost)),
    allowSelfSigned: boolOf(pick(input.allowSelfSigned, existing?.allowSelfSigned)),
    username: strOf(pick(input.username, existing?.username)).slice(0, 200) || undefined,
    from,
    to,
    passwordRef,
  };
}

export class NotifyStore {
  private cached?: NotifyPersistedData;
  vaultProvider?: () => SecretVault | undefined;
  readonly file: string;

  constructor(rootDir: string) {
    this.file = path.join(rootDir, 'data', 'automation-notifications.json');
  }

  read(): NotifyPersistedData {
    if (this.cached) return this.cached;
    const base = emptyData();
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<NotifyPersistedData>;
      this.cached = {
        channels: Array.isArray(raw.channels) ? raw.channels : base.channels,
        policies: raw.policies && typeof raw.policies === 'object' ? raw.policies : base.policies,
        silences: Array.isArray(raw.silences) ? raw.silences : base.silences,
        deliveries: Array.isArray(raw.deliveries) ? raw.deliveries : base.deliveries,
        escalatedAt: raw.escalatedAt && typeof raw.escalatedAt === 'object' ? raw.escalatedAt : base.escalatedAt,
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        try {
          fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
        } catch {
          // 备份失败不阻断读取兜底
        }
      }
      this.cached = base;
    }
    return this.cached;
  }

  save(): void {
    atomicWriteJson(this.file, this.read());
  }

  listChannels(tenantId: string): NotifyChannel[] {
    return this.read().channels.filter((c) => c.tenantId === tenantId);
  }

  getChannel(tenantId: string, id: string): NotifyChannel | undefined {
    return this.read().channels.find((c) => c.tenantId === tenantId && c.id === id);
  }

  private storeSecret(tenantId: string, ref: string, secret: unknown, vault?: SecretVault): string | undefined {
    if (typeof secret === 'string' && secret.trim()) {
      if (!vault) throw new AutomationError(503, 'VAULT_UNAVAILABLE', '密钥保管库不可用，拒绝明文保存通知凭据');
      try {
        vault.set(tenantId, ref, secret.trim());
      } catch {
        throw new AutomationError(503, 'VAULT_UNAVAILABLE', '密钥加密写入失败，请检查本机加密密钥是否可用');
      }
    }
    return vault?.has(tenantId, ref) ? ref : undefined;
  }

  private channelKindFields(
    kind: NotifyChannel['kind'],
    input: Record<string, unknown>,
    existing: NotifyChannel | undefined,
    id: string,
    tenantId: string,
    vault?: SecretVault,
  ): Partial<NotifyChannel> {
    if (kind === 'smtp') {
      const fields = smtpFields(input, existing, id);
      const storedRef = this.storeSecret(tenantId, fields.passwordRef, input.password, vault);
      return { ...fields, passwordRef: storedRef, hasSecret: Boolean(storedRef) };
    }
    const url = assertHttpUrl(pick(input.url, existing?.url));
    const secretRef = strOf(pick(input.secretRef, pick(existing?.secretRef, `notify-${id}-secret`)));
    const storedSecretRef = this.storeSecret(tenantId, secretRef, input.secret, vault);
    const imProvider = strOf(pick(input.imProvider, pick(existing?.imProvider, 'feishu')));
    if (!['feishu', 'dingtalk', 'wecom', 'generic'].includes(imProvider)) {
      throw new AutomationError(400, 'INVALID_CHANNEL', 'IM 平台须为 feishu/dingtalk/wecom/generic');
    }
    return {
      url,
      secretRef: storedSecretRef,
      hasSecret: Boolean(storedSecretRef),
      allowPrivateUrl: boolOf(pick(input.allowPrivateUrl, existing?.allowPrivateUrl)),
      headerName: strOf(pick(input.headerName, pick(existing?.headerName, 'Authorization'))).slice(0, 60),
      imProvider: kind === 'im' ? (imProvider as NotifyChannel['imProvider']) : 'generic',
    };
  }

  upsertChannel(tenantId: string, input: Record<string, unknown>, vault?: SecretVault): NotifyChannel {
    const effectiveVault = vault ?? this.vaultProvider?.();
    const data = this.read();
    const existing = typeof input.id === 'string' ? this.getChannel(tenantId, input.id) : undefined;
    const kind = pick(input.kind, existing?.kind ?? 'webhook') as NotifyChannel['kind'];
    if (!['webhook', 'smtp', 'im'].includes(kind)) throw new AutomationError(400, 'INVALID_CHANNEL', '通知类型须为 webhook/smtp/im');
    const name = strOf(pick(input.name, existing?.name)).slice(0, 80);
    if (!name) throw new AutomationError(400, 'INVALID_CHANNEL', '渠道名称不能为空');
    const now = Date.now();
    const id = existing?.id ?? randomUUID();
    if (!existing && data.channels.filter((c) => c.tenantId === tenantId).length >= NOTIFY_LIMITS.maxChannels) {
      throw new AutomationError(400, 'NOTIFY_CHANNEL_LIMIT', `最多配置 ${NOTIFY_LIMITS.maxChannels} 个通知渠道`);
    }
    const merged: NotifyChannel = {
      id,
      tenantId,
      name,
      kind,
      enabled: boolOf(pick(input.enabled, existing?.enabled ?? true)),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...this.channelKindFields(kind, input, existing, id, tenantId, effectiveVault),
    };
    data.channels = existing ? data.channels.map((c) => (c.id === id ? merged : c)) : [...data.channels, merged];
    this.save();
    return merged;
  }

  deleteChannel(tenantId: string, id: string): boolean {
    const data = this.read();
    const before = data.channels.length;
    data.channels = data.channels.filter((c) => !(c.tenantId === tenantId && c.id === id));
    if (data.channels.length === before) return false;
    const policy = this.getPolicy(tenantId);
    policy.defaultChannelIds = policy.defaultChannelIds.filter((cid) => cid !== id);
    policy.routes = policy.routes
      .map((r) => ({ ...r, channelIds: r.channelIds.filter((cid) => cid !== id) }))
      .filter((r) => r.channelIds.length > 0);
    data.policies[tenantId] = policy;
    this.save();
    return true;
  }

  getPolicy(tenantId: string): NotifyPolicy {
    return this.read().policies[tenantId] ?? defaultNotifyPolicy();
  }

  savePolicy(tenantId: string, input: unknown): NotifyPolicy {
    const policy = sanitizePolicyInput(input, this.getPolicy(tenantId), this.listChannels(tenantId), tenantId);
    this.read().policies[tenantId] = policy;
    this.save();
    return policy;
  }

  listSilences(tenantId: string, now = Date.now()) {
    return this.read()
      .silences.filter((s) => s.tenantId === tenantId)
      .map((s) => ({ ...s, status: silenceState(s, now) }))
      .sort((a, b) => b.startsAt - a.startsAt);
  }

  addSilence(tenantId: string, input: Record<string, unknown>, createdBy = 'user-api'): NotifySilence {
    const matchers = sanitizeMatchers(input.matchers);
    const startsAt = Number(input.startsAt);
    const endsAt = Number(input.endsAt);
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt || endsAt - startsAt > 30 * 86_400_000) {
      throw new AutomationError(400, 'INVALID_SILENCE', '静默结束时间须大于开始时间且不超过 30 天');
    }
    const comment = strOf(input.comment).slice(0, 200);
    if (!comment) throw new AutomationError(400, 'INVALID_SILENCE', '静默原因说明不能为空');
    const data = this.read();
    if (data.silences.filter((s) => s.tenantId === tenantId).length >= NOTIFY_LIMITS.maxSilences) {
      throw new AutomationError(400, 'SILENCE_LIMIT', '静默规则数量已达上限');
    }
    const silence: NotifySilence = {
      id: randomUUID(),
      tenantId,
      matchers,
      startsAt,
      endsAt,
      comment,
      createdBy: strOf(pick(input.createdBy, createdBy)).slice(0, 80),
      createdAt: Date.now(),
    };
    data.silences.push(silence);
    this.save();
    return silence;
  }

  deleteSilence(tenantId: string, id: string): boolean {
    const data = this.read();
    const before = data.silences.length;
    data.silences = data.silences.filter((s) => !(s.tenantId === tenantId && s.id === id));
    if (data.silences.length !== before) this.save();
    return data.silences.length !== before;
  }

  getDelivery(id: string): NotifyDelivery | undefined {
    return this.read().deliveries.find((d) => d.id === id);
  }

  putDelivery(delivery: NotifyDelivery): void {
    this.putDeliveries([delivery]);
  }

  putDeliveries(list: NotifyDelivery[]): void {
    if (!list.length) return;
    const data = this.read();
    const map = new Map(data.deliveries.map((d) => [d.id, d]));
    for (const item of list) map.set(item.id, item);
    data.deliveries = [...map.values()];
    this.pruneDeliveries();
    this.save();
  }

  private pruneDeliveries(): void {
    const data = this.read();
    const isOpen = (d: NotifyDelivery) => ['pending', 'retrying', 'quiet_held'].includes(d.state);
    const keepOpen = data.deliveries.filter(isOpen);
    const closed = data.deliveries
      .filter((d) => !isOpen(d))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, NOTIFY_LIMITS.maxDeliveries);
    data.deliveries = [...keepOpen, ...closed];
  }

  listDeliveries(tenantId: string, state?: NotifyDeliveryState, limit = 80): NotifyDelivery[] {
    return this.read()
      .deliveries.filter((d) => d.tenantId === tenantId && (!state || d.state === state))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.min(200, Math.max(1, limit)));
  }

  allOpenDeliveries(): NotifyDelivery[] {
    return this.read().deliveries.filter((d) => ['pending', 'retrying', 'quiet_held'].includes(d.state));
  }
}
