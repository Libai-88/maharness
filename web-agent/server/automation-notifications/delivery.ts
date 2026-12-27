import { createHmac } from 'node:crypto';
import type { SecretVault } from '../cards/secret-vault';
import { assertPublicHttpUrl, fetchWithPublicRedirects, type GuardedFetchDeps } from '../http/security';
import type { NotifyChannel } from './types';
import { sendSmtpMail } from './smtp';

export interface DeliverRequest {
  tenantId: string;
  channel: NotifyChannel;
  title: string;
  body: string;
  event: string;
  now: number;
  timeoutMs: number;
}

export interface DeliverDeps {
  vault?: SecretVault;
  fetchDeps?: GuardedFetchDeps;
}

/** 飞书官方签名：以 `${timestamp秒}\n${secret}` 为 HMAC-SHA256 的 key，对空字符串签名后 base64。 */
export function feishuSign(secret: string, timestampSec: number): string {
  return createHmac('sha256', `${timestampSec}\n${secret}`).update('').digest('base64');
}

/** 钉钉官方签名：以 secret 为 key，对 `${timestamp毫秒}\n${secret}` 做 HMAC-SHA256 后 base64 + encodeURIComponent。 */
export function dingtalkSign(secret: string, timestampMs: number): { timestamp: string; sign: string } {
  const ts = String(timestampMs);
  const digest = createHmac('sha256', secret).update(`${ts}\n${secret}`).digest('base64');
  return { timestamp: ts, sign: encodeURIComponent(digest) };
}

function safeHeaderName(name: string): string {
  return /^[A-Za-z0-9-]{1,60}$/.test(name) ? name : 'Authorization';
}

function buildFeishuBody(text: string, now: number, secret: string | undefined): Record<string, unknown> {
  const body: Record<string, unknown> = { msg_type: 'text', content: { text } };
  if (secret) {
    const ts = Math.floor(now / 1000);
    body.timestamp = String(ts);
    body.sign = feishuSign(secret, ts);
  }
  return body;
}

function buildImPayload(
  channel: NotifyChannel,
  title: string,
  bodyText: string,
  now: number,
  secret: string | undefined,
): { url: string; body: Record<string, unknown> } {
  const url = channel.url ?? '';
  const provider = channel.imProvider ?? 'generic';
  const text = `${title}\n${bodyText}`;
  if (provider === 'feishu') return { url, body: buildFeishuBody(text, now, secret) };
  if (provider === 'dingtalk') {
    let finalUrl = url;
    if (secret) {
      const signed = dingtalkSign(secret, now);
      finalUrl = `${url}${url.includes('?') ? '&' : '?'}timestamp=${signed.timestamp}&sign=${signed.sign}`;
    }
    return { url: finalUrl, body: { msgtype: 'text', text: { content: text } } };
  }
  if (provider === 'wecom') return { url, body: { msgtype: 'text', text: { content: text } } };
  return { url, body: { title, text, event: 'alert' } };
}

/** 严格检查 IM 业务层返回码：飞书/钉钉/企微签名或关键字错误常返回 HTTP 200 但 code/errcode 非 0。 */
function assertImBusinessOk(provider: string, json: unknown): void {
  if (provider === 'generic') return;
  if (!json || typeof json !== 'object') throw new Error('IM 机器人返回非 JSON 响应');
  const record = json as Record<string, unknown>;
  if (record.code !== undefined) {
    if (Number(record.code) !== 0) throw new Error(`IM 返回业务错误码 ${record.code}`);
    return;
  }
  if (record.errcode !== undefined && Number(record.errcode) !== 0) throw new Error(`IM 返回业务错误码 ${record.errcode}`);
  if (record.StatusCode !== undefined && Number(record.StatusCode) !== 0) throw new Error(`IM 返回 StatusCode ${record.StatusCode}`);
}

function buildAuthHeader(channel: NotifyChannel, secret: string | undefined): Record<string, string> {
  if (!secret) return {};
  const header = safeHeaderName(channel.headerName || 'Authorization');
  const value = header.toLowerCase() === 'authorization' && !secret.startsWith('Bearer ') ? `Bearer ${secret}` : secret;
  return { [header]: value };
}

async function sendHttpChannel(req: DeliverRequest, deps: DeliverDeps): Promise<void> {
  const { channel } = req;
  const secret =
    channel.secretRef && deps.vault
      ? deps.vault.get(req.tenantId, channel.secretRef, { subject: `automation-${channel.kind}` })
      : undefined;
  const isIm = channel.kind === 'im';
  const payload = isIm
    ? buildImPayload(channel, req.title, req.body, req.now, secret)
    : { url: channel.url ?? '', body: { title: req.title, text: req.body, event: req.event } };
  const headers = { 'Content-Type': 'application/json; charset=utf-8', ...(isIm ? {} : buildAuthHeader(channel, secret)) };
  const baseDeps = deps.fetchDeps ?? {};
  const fetchDeps: GuardedFetchDeps = {
    ...baseDeps,
    // 通知 webhook 默认必须严格拒私网，不能沿用 LLM 网关的 assertProviderBaseUrl（模型网关常允许本机私网地址）
    assertUrl: baseDeps.assertUrl ?? ((raw: string) => assertPublicHttpUrl(raw, { allowPrivate: Boolean(channel.allowPrivateUrl) })),
  };
  const res = await fetchWithPublicRedirects(
    payload.url,
    { method: 'POST', headers, body: JSON.stringify(payload.body), signal: AbortSignal.timeout(req.timeoutMs) },
    fetchDeps,
  );
  if (res.status < 200 || res.status >= 300) throw new Error(`Webhook 返回 HTTP ${res.status}`);
  if (isIm) assertImBusinessOk(channel.imProvider ?? 'generic', await res.json().catch(() => undefined));
}

async function sendSmtpForChannel(req: DeliverRequest, deps: DeliverDeps): Promise<void> {
  const { channel } = req;
  if (!channel.host || !channel.from || !channel.to?.length) throw new Error('SMTP 渠道缺少主机、发件人或收件人');
  const password =
    channel.passwordRef && deps.vault ? deps.vault.get(req.tenantId, channel.passwordRef, { subject: 'automation-smtp' }) : undefined;
  await sendSmtpMail(
    {
      host: channel.host,
      port: channel.port ?? 587,
      secure: Boolean(channel.secure),
      startTls: channel.startTls !== false,
      allowPrivateHost: Boolean(channel.allowPrivateHost),
      allowSelfSigned: Boolean(channel.allowSelfSigned),
      username: channel.username,
      password,
      timeoutMs: req.timeoutMs,
    },
    { from: channel.from, to: channel.to, subject: req.title, text: req.body },
  );
}

export async function sendToChannel(req: DeliverRequest, deps: DeliverDeps): Promise<void> {
  if (req.channel.kind === 'smtp') return sendSmtpForChannel(req, deps);
  if (!req.channel.url) throw new Error('通知渠道缺少 URL');
  return sendHttpChannel(req, deps);
}
