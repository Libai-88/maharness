import { useState } from 'react';
import { Send, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { notifyApi, type NotifyChannel } from '../../utils/wave55-api';

const KIND_LABEL: Record<NotifyChannel['kind'], string> = { webhook: 'Webhook', im: 'IM 机器人', smtp: '邮件 SMTP' };
const inputCls = 'h-9 rounded-md border border-input bg-background px-2.5 text-xs w-full';

interface DraftChannel {
  name: string;
  kind: NotifyChannel['kind'];
  url: string;
  secret: string;
  imProvider: string;
  host: string;
  port: string;
  from: string;
  to: string;
  username: string;
  allowPrivateUrl: boolean;
}

const emptyDraft = (): DraftChannel => ({
  name: '',
  kind: 'webhook',
  url: '',
  secret: '',
  imProvider: 'feishu',
  host: '',
  port: '587',
  from: '',
  to: '',
  username: '',
  allowPrivateUrl: false,
});

function draftPayload(d: DraftChannel): Record<string, unknown> {
  const base: Record<string, unknown> = { name: d.name.trim(), kind: d.kind };
  if (d.kind === 'smtp') {
    return {
      ...base,
      host: d.host.trim(),
      port: Number(d.port) || 587,
      startTls: false,
      from: d.from.trim(),
      to: d.to
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      username: d.username.trim() || undefined,
      password: d.secret || undefined,
      allowPrivateHost: d.allowPrivateUrl,
    };
  }
  return {
    ...base,
    url: d.url.trim(),
    secret: d.secret || undefined,
    imProvider: d.kind === 'im' ? d.imProvider : undefined,
    allowPrivateUrl: d.allowPrivateUrl,
  };
}

function SmtpDraftFields({ draft, set }: { draft: DraftChannel; set: (p: Partial<DraftChannel>) => void }) {
  return (
    <>
      <Input placeholder="SMTP 主机，如 smtp.example.com" value={draft.host} onChange={(e) => set({ host: e.target.value })} />
      <Input placeholder="端口 465/587" value={draft.port} onChange={(e) => set({ port: e.target.value })} />
      <Input placeholder="发件人 from@example.com" value={draft.from} onChange={(e) => set({ from: e.target.value })} />
      <Input placeholder="收件人（逗号分隔）" value={draft.to} onChange={(e) => set({ to: e.target.value })} />
      <Input placeholder="登录用户名（可选）" value={draft.username} onChange={(e) => set({ username: e.target.value })} />
      <Input
        type="password"
        placeholder="SMTP 密码（存加密 Vault）"
        value={draft.secret}
        onChange={(e) => set({ secret: e.target.value })}
      />
    </>
  );
}

function WebhookDraftFields({ draft, set }: { draft: DraftChannel; set: (p: Partial<DraftChannel>) => void }) {
  return (
    <>
      <Input
        className="sm:col-span-2"
        placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
        value={draft.url}
        onChange={(e) => set({ url: e.target.value })}
        data-testid="notify-channel-url"
      />
      {draft.kind === 'im' ? (
        <select className={inputCls} value={draft.imProvider} onChange={(e) => set({ imProvider: e.target.value })} aria-label="IM 平台">
          <option value="feishu">飞书（支持签名密钥）</option>
          <option value="dingtalk">钉钉（加签）</option>
          <option value="wecom">企业微信</option>
          <option value="generic">通用 JSON</option>
        </select>
      ) : null}
      <Input
        type="password"
        placeholder={draft.kind === 'im' ? '签名密钥 secret（可选，存加密 Vault）' : 'Bearer Token / 密钥（可选）'}
        value={draft.secret}
        onChange={(e) => set({ secret: e.target.value })}
      />
    </>
  );
}

function ChannelFormFields({ draft, onChange }: { draft: DraftChannel; onChange: (next: DraftChannel) => void }) {
  const set = (patch: Partial<DraftChannel>) => onChange({ ...draft, ...patch });
  return (
    <div className="grid gap-2 sm:grid-cols-2" data-testid="notify-channel-form">
      <Input
        placeholder="渠道名称（如：飞书告警群）"
        value={draft.name}
        onChange={(e) => set({ name: e.target.value })}
        data-testid="notify-channel-name"
      />
      <select
        className={inputCls}
        value={draft.kind}
        onChange={(e) => set({ kind: e.target.value as NotifyChannel['kind'] })}
        aria-label="通知类型"
      >
        <option value="webhook">通用 Webhook</option>
        <option value="im">IM 自定义机器人（飞书/钉钉/企微）</option>
        <option value="smtp">邮件 SMTP</option>
      </select>
      {draft.kind === 'smtp' ? <SmtpDraftFields draft={draft} set={set} /> : <WebhookDraftFields draft={draft} set={set} />}
      <label className="flex items-center gap-2 text-xs text-muted-foreground sm:col-span-2">
        <input type="checkbox" checked={draft.allowPrivateUrl} onChange={(e) => set({ allowPrivateUrl: e.target.checked })} />
        允许连接内网/本机地址（默认关闭以防 SSRF 探测，仅自有可信网关勾选）
      </label>
    </div>
  );
}

function ChannelRow({
  channel,
  onTest,
  onDelete,
  busy,
}: {
  channel: NotifyChannel;
  onTest: () => void;
  onDelete: () => void;
  busy: boolean;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs"
      data-testid={`notify-channel-row-${channel.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{channel.name}</span>
        <Badge variant="outline">{KIND_LABEL[channel.kind]}</Badge>
        {channel.hasSecret ? <Badge variant="secondary">已加密存钥</Badge> : null}
        <span className="text-muted-foreground">{channel.kind === 'smtp' ? `${channel.host}:${channel.port}` : channel.url}</span>
      </div>
      <div className="flex items-center gap-1.5">
        <Button size="sm" variant="outline" disabled={busy} onClick={onTest} data-testid={`notify-test-${channel.id}`}>
          <Send data-icon="inline-start" /> 测试发送
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onDelete} aria-label={`删除渠道 ${channel.name}`}>
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

export function AutomationNotifyChannels({
  channels,
  onChanged,
  notify,
}: {
  channels: NotifyChannel[];
  onChanged: () => Promise<void>;
  notify: (msg: string, err?: boolean) => void;
}) {
  const [draft, setDraft] = useState<DraftChannel>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>, okMsg: string) => {
    setBusy(true);
    try {
      await fn();
      notify(okMsg);
      await onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };
  const create = () =>
    run(async () => {
      await notifyApi.saveChannel(draftPayload(draft));
      setDraft(emptyDraft());
    }, '通知渠道已保存（凭据仅写入加密 Vault）');
  const test = (c: NotifyChannel) =>
    run(async () => {
      const r = await notifyApi.testChannel(c.id);
      if (!r.ok) throw new Error(r.error || '测试投递失败');
    }, `渠道「${c.name}」测试消息已送达`);
  return (
    <section className="flex flex-col gap-3" data-testid="notify-channels-section">
      <div className="flex flex-col gap-2">
        {!channels.length ? (
          <p className="text-xs text-muted-foreground">尚未配置外部渠道；配置后自动化严重告警/超时未确认可推送到 IM 或邮件。</p>
        ) : null}
        {channels.map((c) => (
          <ChannelRow
            key={c.id}
            channel={c}
            busy={busy}
            onTest={() => void test(c)}
            onDelete={() => void run(() => notifyApi.deleteChannel(c.id).then(() => undefined), '通知渠道已删除')}
          />
        ))}
      </div>
      <ChannelFormFields draft={draft} onChange={setDraft} />
      <div>
        <Button size="sm" disabled={busy || !draft.name.trim()} onClick={() => void create()} data-testid="notify-channel-save">
          添加渠道
        </Button>
      </div>
    </section>
  );
}
