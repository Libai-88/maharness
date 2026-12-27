import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { observabilityApi } from '../../observability-api';
import type { OtelConfigView, OtelStatusView } from '../../observability-types';
import { Notice } from '../settings-common';

const SAMPLING_OPTIONS: { value: OtelConfigView['sampling']; label: string }[] = [
  { value: 'parentbased_traceidratio', label: '父采样优先 + TraceID 比例' },
  { value: 'always_on', label: '全量采样' },
  { value: 'always_off', label: '全部丢弃' },
  { value: 'off', label: '关闭导出器' },
];

function OtelMetricsGrid({ status }: { status: OtelStatusView }) {
  return (
    <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3" data-testid="otel-metrics">
      <span>
        队列深度：<b>{status.queueDepth ?? 0}</b>
      </span>
      <span>
        已导出 span：<b>{status.exportedSpans ?? 0}</b>
      </span>
      <span>
        背压丢弃：<b>{status.droppedSpans ?? 0}</b>
      </span>
      <span>
        重试请求：<b>{status.retriedRequests ?? 0}</b>
      </span>
      <span>
        失败批次：<b>{status.failedBatches ?? 0}</b>
      </span>
      <span>
        采样 span：<b>{status.sampledSpans ?? 0}</b>
      </span>
    </div>
  );
}

function OtelBasicFields({ cfg, setCfg }: { cfg: OtelConfigView; setCfg: (c: OtelConfigView) => void }) {
  return (
    <>
      <Field>
        <FieldLabel htmlFor="otel-endpoint">OTLP/HTTP 接收端地址</FieldLabel>
        <Input
          id="otel-endpoint"
          placeholder="http://127.0.0.1:4318/v1/traces"
          value={cfg.endpoint}
          onChange={(e) => setCfg({ ...cfg, endpoint: e.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="otel-service">服务名（service.name）</FieldLabel>
        <Input id="otel-service" value={cfg.serviceName} onChange={(e) => setCfg({ ...cfg, serviceName: e.target.value })} />
      </Field>
    </>
  );
}

function OtelSamplingFields({
  cfg,
  setCfg,
  ratioText,
  setRatioText,
}: {
  cfg: OtelConfigView;
  setCfg: (c: OtelConfigView) => void;
  ratioText: string;
  setRatioText: (v: string) => void;
}) {
  return (
    <>
      <Field>
        <FieldDescription>采样策略（基于 TraceID 的确定性分桶，同一 trace 决策一致）</FieldDescription>
        <div className="flex flex-wrap gap-2">
          {SAMPLING_OPTIONS.map((opt) => (
            <Button
              key={opt.value}
              type="button"
              size="sm"
              variant={cfg.sampling === opt.value ? 'default' : 'outline'}
              aria-pressed={cfg.sampling === opt.value}
              onClick={() => setCfg({ ...cfg, sampling: opt.value })}
            >
              {opt.label}
            </Button>
          ))}
        </div>
      </Field>
      <Field>
        <FieldLabel htmlFor="otel-ratio">采样比例（0-1）</FieldLabel>
        <Input id="otel-ratio" inputMode="decimal" value={ratioText} onChange={(e) => setRatioText(e.target.value)} />
      </Field>
    </>
  );
}

function OtelFields({
  cfg,
  setCfg,
  ratioText,
  setRatioText,
  headersText,
  setHeadersText,
}: {
  cfg: OtelConfigView;
  setCfg: (c: OtelConfigView) => void;
  ratioText: string;
  setRatioText: (v: string) => void;
  headersText: string;
  setHeadersText: (v: string) => void;
}) {
  return (
    <>
      <OtelBasicFields cfg={cfg} setCfg={setCfg} />
      <OtelSamplingFields cfg={cfg} setCfg={setCfg} ratioText={ratioText} setRatioText={setRatioText} />
      <Field>
        <FieldLabel htmlFor="otel-headers">认证 Headers（JSON；值为 __MASKED__ 时保留原值）</FieldLabel>
        <textarea
          id="otel-headers"
          aria-label="OTLP 请求头 JSON"
          className="min-h-20 rounded-md border bg-transparent px-3 py-2 font-mono text-xs"
          value={headersText}
          onChange={(e) => setHeadersText(e.target.value)}
        />
      </Field>
    </>
  );
}

async function saveOtelInput(
  cfg: OtelConfigView,
  ratioText: string,
  headersText: string,
  applyView: (c: OtelConfigView, s: OtelStatusView) => void,
) {
  try {
    const headers = JSON.parse(headersText || '{}') as Record<string, string>;
    const res = await observabilityApi.saveOtel({ ...cfg, headers, samplingRatio: Number(ratioText) });
    applyView(res.config, res.status);
    toast.success('OTel 采集与采样配置已热生效并持久化');
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '保存失败：请检查 endpoint 与 headers JSON');
  }
}

async function flushOtelNow(setStatus: (s: OtelStatusView) => void) {
  try {
    const res = await observabilityApi.flushOtel();
    setStatus(res.status ?? {});
    toast.success('已手动触发 OTel 批次导出');
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err));
  }
}

function OtelHeader({ cfg, setCfg }: { cfg: OtelConfigView | null; setCfg: (c: OtelConfigView) => void }) {
  return (
    <CardHeader>
      <div className="flex items-center justify-between gap-2">
        <CardTitle>OpenTelemetry 生产级导出</CardTitle>
        <Button
          type="button"
          size="sm"
          variant={cfg?.enabled ? 'default' : 'outline'}
          aria-pressed={cfg?.enabled ?? false}
          onClick={() => cfg && setCfg({ ...cfg, enabled: !cfg.enabled })}
        >
          {cfg?.enabled ? '已启用导出' : '已暂停导出'}
        </Button>
      </div>
      <CardDescription>
        对标 OpenTelemetry Collector 批处理管线：TraceID 确定性采样、有界队列背压、指数退避与 Retry-After、Header 脱敏保留。
      </CardDescription>
    </CardHeader>
  );
}

function useOtelState(refreshToken: number) {
  const [cfg, setCfg] = useState<OtelConfigView | null>(null);
  const [status, setStatus] = useState<OtelStatusView>({});
  const [ratioText, setRatioText] = useState('1');
  const [headersText, setHeadersText] = useState('{}');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const applyView = useCallback((c: OtelConfigView, s: OtelStatusView) => {
    setCfg(c);
    setStatus(s ?? {});
    setRatioText(String(c.samplingRatio));
    setHeadersText(JSON.stringify(c.headers ?? {}, null, 2));
  }, []);
  const load = useCallback(async () => {
    try {
      const res = await observabilityApi.otel();
      applyView(res.config, res.status);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [applyView]);
  useEffect(() => {
    void load();
  }, [load, refreshToken]);
  const save = async () => {
    if (!cfg || busy) return;
    setBusy(true);
    await saveOtelInput(cfg, ratioText, headersText, applyView);
    setBusy(false);
  };
  return { cfg, setCfg, status, setStatus, ratioText, setRatioText, headersText, setHeadersText, error, busy, save };
}

function OtelCardBody({ st, onFlush }: { st: ReturnType<typeof useOtelState>; onFlush: () => void }) {
  const { cfg, setCfg, status, ratioText, setRatioText, headersText, setHeadersText, error, busy, save } = st;
  return (
    <CardContent>
      {error ? <Notice ok={false}>OTel 状态读取失败：{error}</Notice> : null}
      {cfg ? (
        <FieldGroup>
          <OtelMetricsGrid status={status} />
          <OtelFields
            cfg={cfg}
            setCfg={setCfg}
            ratioText={ratioText}
            setRatioText={setRatioText}
            headersText={headersText}
            setHeadersText={setHeadersText}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => void save()}>
              保存并热生效
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onFlush}>
              立即 Flush
            </Button>
            <Badge variant="outline">maxBatchSize={cfg.maxBatchSize}</Badge>
          </div>
        </FieldGroup>
      ) : null}
    </CardContent>
  );
}

export default function OtelConfigCard({ refreshToken }: { refreshToken: number }) {
  const st = useOtelState(refreshToken);
  return (
    <Card className="settings-card" data-testid="otel-config-card">
      <OtelHeader cfg={st.cfg} setCfg={st.setCfg} />
      <OtelCardBody st={st} onFlush={() => void flushOtelNow(st.setStatus)} />
    </Card>
  );
}
