import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { notifyApi, type NotifyChannel, type NotifyPolicy } from '../../utils/wave55-api';

const inputCls = 'h-9 rounded-md border border-input bg-background px-2.5 text-xs w-full';

function PolicyNumericGrid({ policy, onChange }: { policy: NotifyPolicy; onChange: (p: NotifyPolicy) => void }) {
  const fields: Array<{ key: 'escalateAfterMinutes' | 'groupIntervalMs' | 'maxAttempts' | 'retryBaseMs'; label: string }> = [
    { key: 'escalateAfterMinutes', label: '未确认超时升级(分钟)' },
    { key: 'groupIntervalMs', label: '分组聚合窗口(毫秒)' },
    { key: 'maxAttempts', label: '最大投递尝试次数' },
    { key: 'retryBaseMs', label: '退避基数(毫秒)' },
  ];
  return (
    <div className="grid gap-2 sm:grid-cols-4">
      {fields.map((f) => (
        <div key={f.key} className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          <span>{f.label}</span>
          <Input
            type="number"
            aria-label={f.label}
            value={policy[f.key]}
            onChange={(e) => onChange({ ...policy, [f.key]: Number(e.target.value) })}
            data-testid={`notify-policy-${f.key}`}
          />
        </div>
      ))}
    </div>
  );
}

function QuietHoursEditor({ policy, onChange }: { policy: NotifyPolicy; onChange: (p: NotifyPolicy) => void }) {
  const q = policy.quietHours;
  const setQ = (patch: Partial<NotifyPolicy['quietHours']>) => onChange({ ...policy, quietHours: { ...q, ...patch } });
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md bg-muted/40 p-2.5 text-xs" data-testid="notify-quiet-hours">
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={q.enabled}
          onChange={(e) => setQ({ enabled: e.target.checked })}
          data-testid="notify-quiet-enabled"
        />
        免打扰时段（critical 可穿透）
      </label>
      <Input className="w-24" aria-label="免打扰开始时间" value={q.start} onChange={(e) => setQ({ start: e.target.value })} />
      <span className="text-muted-foreground">至</span>
      <Input className="w-24" aria-label="免打扰结束时间" value={q.end} onChange={(e) => setQ({ end: e.target.value })} />
      <select
        className={`${inputCls} w-44`}
        value={q.timeZone}
        onChange={(e) => setQ({ timeZone: e.target.value })}
        aria-label="免打扰时区"
      >
        {['Asia/Shanghai', 'Asia/Tokyo', 'UTC', 'Europe/London', 'America/New_York', 'America/Los_Angeles'].map((tz) => (
          <option key={tz} value={tz}>
            {tz}
          </option>
        ))}
      </select>
      <label className="flex items-center gap-1.5 text-muted-foreground">
        <input type="checkbox" checked={q.suppressCritical} onChange={(e) => setQ({ suppressCritical: e.target.checked })} />连 critical
        也静默
      </label>
    </div>
  );
}

function PolicySwitches({ draft, onChange }: { draft: NotifyPolicy; onChange: (p: NotifyPolicy) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-4 text-xs">
      <label className="flex items-center gap-1.5 font-medium">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => onChange({ ...draft, enabled: e.target.checked })}
          data-testid="notify-policy-enabled"
        />
        启用外部通知总开关
      </label>
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={draft.inhibitCritical}
          onChange={(e) => onChange({ ...draft, inhibitCritical: e.target.checked })}
        />
        严重告警抑制普通告警
      </label>
      <label className="flex items-center gap-1.5">
        <input type="checkbox" checked={draft.sendResolved} onChange={(e) => onChange({ ...draft, sendResolved: e.target.checked })} />
        推送恢复通知
      </label>
    </div>
  );
}

function DefaultChannelPicker({
  draft,
  channels,
  onChange,
}: {
  draft: NotifyPolicy;
  channels: NotifyChannel[];
  onChange: (p: NotifyPolicy) => void;
}) {
  const toggle = (id: string) => {
    const ids = draft.defaultChannelIds.includes(id) ? draft.defaultChannelIds.filter((x) => x !== id) : [...draft.defaultChannelIds, id];
    onChange({ ...draft, defaultChannelIds: ids });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-muted-foreground">默认投递渠道：</span>
      {channels.map((c) => (
        <label key={c.id} className="flex items-center gap-1 rounded-md border border-border px-2 py-1">
          <input type="checkbox" checked={draft.defaultChannelIds.includes(c.id)} onChange={() => toggle(c.id)} />
          {c.name}
        </label>
      ))}
      {!channels.length ? <span className="text-muted-foreground">请先添加通知渠道</span> : null}
    </div>
  );
}

export function AutomationNotifyPolicyPanel({
  policy,
  channels,
  onSaved,
}: {
  policy: NotifyPolicy | null;
  channels: NotifyChannel[];
  onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<NotifyPolicy | null>(policy);
  const [msg, setMsg] = useState('');
  useEffect(() => setDraft(policy), [policy]);
  if (!draft) return null;
  const save = async () => {
    setMsg('');
    try {
      await notifyApi.savePolicy(draft);
      setMsg('策略已保存');
      await onSaved();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <section className="flex flex-col gap-3" data-testid="notify-policy-section">
      <PolicySwitches draft={draft} onChange={setDraft} />
      <DefaultChannelPicker draft={draft} channels={channels} onChange={setDraft} />
      <PolicyNumericGrid policy={draft} onChange={setDraft} />
      <QuietHoursEditor policy={draft} onChange={setDraft} />
      <div className="flex items-center gap-3">
        <Button size="sm" onClick={() => void save()} data-testid="notify-policy-save">
          保存路由策略
        </Button>
        {msg ? (
          <span className="text-xs text-muted-foreground" data-testid="notify-policy-msg">
            {msg}
          </span>
        ) : null}
      </div>
    </section>
  );
}
