import { useCallback, useEffect, useState } from 'react';
import { BellRing, ChevronDown, ChevronRight } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { notifyApi, type NotifyChannel, type NotifyDelivery, type NotifyPolicy, type NotifySilence } from '../../utils/wave55-api';
import { AutomationNotifyChannels } from './AutomationNotifyChannels';
import { AutomationNotifyPolicyPanel } from './AutomationNotifyPolicyPanel';
import { NotifyDeliveriesSection, NotifySilencesSection } from './AutomationNotifySilencesDeliveries';

interface Snapshot {
  channels: NotifyChannel[];
  policy: NotifyPolicy | null;
  silences: NotifySilence[];
  deliveries: NotifyDelivery[];
}

const EMPTY: Snapshot = { channels: [], policy: null, silences: [], deliveries: [] };

function NotifyPanelBody({ snap, load, notify }: { snap: Snapshot; load: () => Promise<void>; notify: (m: string, e?: boolean) => void }) {
  return (
    <div className="mt-4 flex flex-col gap-5">
      <AutomationNotifyChannels channels={snap.channels} onChanged={load} notify={notify} />
      <div className="border-t border-border/60 pt-4">
        <AutomationNotifyPolicyPanel policy={snap.policy} channels={snap.channels} onSaved={load} />
      </div>
      <div className="flex flex-col gap-2 border-t border-border/60 pt-4">
        <h4 className="text-xs font-semibold text-muted-foreground">维护静默规则（Alertmanager Silence）</h4>
        <NotifySilencesSection silences={snap.silences} onChanged={load} />
      </div>
      <div className="flex flex-col gap-2 border-t border-border/60 pt-4">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold text-muted-foreground">最近投递记录（降级自动本地兜底）</h4>
          <Button size="sm" variant="ghost" onClick={() => void load()}>
            刷新记录
          </Button>
        </div>
        <NotifyDeliveriesSection deliveries={snap.deliveries} onChanged={load} />
      </div>
    </div>
  );
}

export default function AutomationNotifyPanel() {
  const [open, setOpen] = useState(false);
  const [snap, setSnap] = useState<Snapshot>(EMPTY);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const [ch, pol, sil, del] = await Promise.all([
        notifyApi.channels(),
        notifyApi.policy(),
        notifyApi.silences(),
        notifyApi.deliveries(),
      ]);
      const p = pol?.policy;
      const policy = p && Array.isArray(p.defaultChannelIds) && p.quietHours && typeof p.quietHours.start === 'string' ? p : null;
      setSnap({
        channels: Array.isArray(ch?.channels) ? ch.channels : [],
        policy,
        silences: Array.isArray(sil?.silences) ? sil.silences : [],
        deliveries: Array.isArray(del?.deliveries) ? del.deliveries : [],
      });
      setLoaded(true);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (open && !loaded) void load();
  }, [open, loaded, load]);

  const notify = useCallback((msg: string, isError = false) => {
    if (isError) toast.error(msg);
    else toast.success(msg);
  }, []);

  const hasDegraded = snap.deliveries.some((d) => d.state === 'degraded');
  return (
    <section className="rounded-xl border border-border bg-card/50 p-4" data-testid="automation-notify-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          className="flex items-center gap-2 text-left text-sm font-semibold"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          data-testid="automation-notify-toggle"
        >
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          <BellRing className="size-4 text-primary" />
          外部通知与告警路由（IM/Webhook/SMTP · 静默 · 免打扰 · 超时升级）
        </button>
        {loaded && hasDegraded ? (
          <span className="rounded-md bg-destructive/15 px-2 py-0.5 text-xs text-destructive">有降级待重发投递</span>
        ) : null}
      </div>
      {open ? <NotifyPanelBody snap={snap} load={load} notify={notify} /> : null}
    </section>
  );
}
