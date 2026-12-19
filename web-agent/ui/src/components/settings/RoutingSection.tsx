import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { configApi, type RuntimeConfig } from '../../api';
import type { ProviderInfo } from '../../types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import { SettingsHeading } from '../settings-common';

function FallbackChain({ nodes }: { nodes: { id: string; label: string }[] }) {
  return (
    <div className="settings-routing-chain" aria-hidden="true">
      <span className="settings-chain-node settings-chain-primary">
        <small>主线路</small>
        <b>当前所选模型</b>
      </span>
      {nodes.length === 0 ? (
        <span className="settings-chain-node settings-chain-empty">尚未启用备用线路</span>
      ) : (
        nodes.map((node, index) => (
          <span key={node.id} className="settings-chain-node">
            <small>备用 {String(index + 1).padStart(2, '0')}</small>
            <b>{node.label}</b>
          </span>
        ))
      )}
    </div>
  );
}

function FallbackRow({
  providerId,
  order,
  label,
  enabled,
  disabled,
  onToggle,
}: {
  providerId: string;
  order: number;
  label: string;
  enabled: boolean;
  disabled: boolean;
  onToggle: (checked: boolean) => void;
}) {
  return (
    <Field orientation="horizontal" className="settings-route-row" data-on={enabled}>
      <span className="settings-route-order" aria-hidden="true">
        {enabled ? String(order).padStart(2, '0') : '--'}
      </span>
      <FieldContent>
        <FieldLabel htmlFor={`fallback-${providerId}`}>{label}</FieldLabel>
        <FieldDescription>{enabled ? `备用顺序 ${order}` : '未启用备用'}</FieldDescription>
      </FieldContent>
      <Switch id={`fallback-${providerId}`} checked={enabled} disabled={disabled} onCheckedChange={onToggle} />
    </Field>
  );
}

interface RoutingProps {
  providers: ProviderInfo[];
}

export default function RoutingSection({ providers }: RoutingProps) {
  const [cfg, setCfg] = useState<RuntimeConfig | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void configApi
      .get()
      .then(setCfg)
      .catch((error) => toast.error(String(error)));
  }, []);
  const selected = cfg?.agent?.fallbackProviders ?? [];
  const save = async (ids: string[]) => {
    if (!cfg) return;
    setBusy(true);
    try {
      await configApi.patch({ agent: { fallbackProviders: ids } });
      setCfg(await configApi.get());
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  };
  const ids = [...new Set([...providers.filter((provider) => provider.enabled).map((provider) => provider.id), ...selected])];
  const labelOf = (id: string) => providers.find((provider) => provider.id === id)?.label ?? id;
  const isDisabled = (id: string) => !cfg || busy || (!providers.find((provider) => provider.id === id)?.enabled && !selected.includes(id));
  return (
    <>
      <SettingsHeading
        index="02.1"
        title="备用线路"
        description="任务使用当前所选模型；只有明确列出的备用 Provider 才能在主线路不可用时接替。"
      />
      <FallbackChain nodes={selected.map((id) => ({ id, label: labelOf(id) }))} />
      <Card className="settings-card settings-routing-card">
        <CardHeader>
          <CardTitle>调用顺序</CardTitle>
          <CardDescription>
            按开启顺序尝试备用线路。关闭后重新开启可调整顺序；备用线路使用各自的默认模型，费用计入当前任务。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            {!ids.length && <p className="text-sm text-muted-foreground">配置 Provider 后可在此选择备用线路。</p>}
            {ids.map((id) => (
              <FallbackRow
                key={id}
                providerId={id}
                order={selected.indexOf(id) + 1}
                label={labelOf(id)}
                enabled={selected.includes(id)}
                disabled={isDisabled(id)}
                onToggle={(checked) => void save(checked ? [...selected, id] : selected.filter((value) => value !== id))}
              />
            ))}
          </FieldGroup>
        </CardContent>
      </Card>
    </>
  );
}
