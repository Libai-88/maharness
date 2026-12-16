import { Check, Trash2, X } from 'lucide-react';
import type { ProviderDiagnostic, ProviderInfo } from '../../types';
import { ToolCapabilityBadge, ToolCapabilityDetails } from '../ProviderToolCapability';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Spinner } from '@/components/ui/spinner';
import { Notice } from '../settings-common';
import type { ProviderTestResult } from './types';

type ProviderCardProps = {
  provider: ProviderInfo;
  isDefault: boolean;
  testResult?: ProviderTestResult;
  diagnostic?: ProviderDiagnostic | null;
  checking: boolean;
  toggling: boolean;
  onToggle: () => void;
  onCheckTools: () => void;
  onTest: () => void;
  onDiagnostic: () => void;
  onEdit: () => void;
  onRemove: () => void;
};

function ProviderHeader({ provider, toggling, onToggle }: Pick<ProviderCardProps, 'provider' | 'toggling' | 'onToggle'>) {
  return (
    <CardHeader className="provider-head">
      <CardTitle>{provider.label}</CardTitle>
      <CardDescription className="provider-base-url break-all">{provider.baseUrl}</CardDescription>
      <CardAction>
        <div className="flex items-center gap-3">
          {provider.health?.authFailed && (
            <Badge variant="destructive" title={provider.health.lastError}>
              密钥失效
            </Badge>
          )}
          <Switch
            checked={provider.enabled}
            aria-label={`${provider.enabled ? '停用' : '启用'} Provider ${provider.label}`}
            disabled={toggling}
            onCheckedChange={onToggle}
            title={provider.enabled ? '停用' : '启用'}
          />
        </div>
      </CardAction>
    </CardHeader>
  );
}

function ProviderBadges({ provider, isDefault }: Pick<ProviderCardProps, 'provider' | 'isDefault'>) {
  const connected = provider.enabled && (provider.hasKey || provider.protocol === 'ollama');
  const modelCount = provider.models?.length ?? 0;
  return (
    <div className="provider-badges flex flex-wrap gap-2">
      <Badge variant={connected ? 'secondary' : 'outline'}>
        {connected ? (isDefault ? '已配置 · 默认' : '已配置') : !provider.enabled ? '已停用' : '未配置密钥'}
      </Badge>
      <Badge variant="outline">{provider.protocol ?? 'openai'}</Badge>
      {modelCount > 0 && <Badge variant="outline">{modelCount} 模型</Badge>}
      {(provider.models ?? []).some((model) => !!model.vision) && <Badge variant="outline">视觉资料</Badge>}
      <Badge variant="outline">协议支持工具调用</Badge>
      <ToolCapabilityBadge provider={provider} />
    </div>
  );
}

function ProviderDetails({ provider, diagnostic }: Pick<ProviderCardProps, 'provider' | 'diagnostic'>) {
  return (
    <>
      <dl className="provider-param-grid">
        {[
          ['API Key', provider.apiKeyMasked || '—'],
          ['模型', provider.model],
          ['输入价格 / 1M tokens', `$${provider.priceIn ?? '?'}`],
          ['输出价格 / 1M tokens', `$${provider.priceOut ?? '?'}`],
        ].map(([label, value]) => (
          <div key={label} className="provider-param">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {diagnostic && (
        <Notice ok={diagnostic.issues.length === 0}>
          配置：{diagnostic.configured.baseUrl && diagnostic.configured.apiKey && diagnostic.configured.defaultModel ? '完整' : '不完整'} ·
          模型 {diagnostic.models.length} 个 · {diagnostic.issues.length ? diagnostic.issues.join('；') : '未发现问题'}
        </Notice>
      )}
    </>
  );
}

function ProviderActions({
  provider,
  testResult,
  checking,
  onCheckTools,
  onTest,
  onDiagnostic,
  onEdit,
  onRemove,
}: Pick<ProviderCardProps, 'provider' | 'testResult' | 'checking' | 'onCheckTools' | 'onTest' | 'onDiagnostic' | 'onEdit' | 'onRemove'>) {
  return (
    <CardFooter className="provider-actions flex-wrap gap-2">
      <div className="provider-test-group flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={testResult?.pending} onClick={onTest}>
          {testResult?.pending && <Spinner data-icon="inline-start" />}验证密钥
        </Button>
        <Button variant="outline" size="sm" disabled={checking} onClick={onCheckTools}>
          {checking && <Spinner data-icon="inline-start" />}检测工具调用（一次模型请求）
        </Button>
        <Button variant="ghost" size="sm" onClick={onDiagnostic}>
          诊断
        </Button>
        {testResult && !testResult.pending && (
          <Badge variant={testResult.ok ? 'secondary' : 'destructive'} className="provider-test-result">
            {testResult.ok ? <Check /> : <X />}
            {testResult.ms ? `${testResult.ms}ms` : testResult.ok ? '成功' : '失败'}
          </Badge>
        )}
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={onEdit}>
          编辑
        </Button>
        <Button variant="destructive" size="icon-sm" aria-label={`删除 Provider ${provider.label}`} onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
    </CardFooter>
  );
}

export function ProviderCard(props: ProviderCardProps) {
  const state = props.provider.health?.authFailed ? 'error' : !props.provider.enabled ? 'off' : 'ready';
  return (
    <Card className="settings-card provider-card" data-state={state}>
      <ProviderHeader provider={props.provider} toggling={props.toggling} onToggle={props.onToggle} />
      <CardContent className="flex flex-col gap-4">
        <ProviderBadges provider={props.provider} isDefault={props.isDefault} />
        <ToolCapabilityDetails provider={props.provider} />
        <ProviderDetails provider={props.provider} diagnostic={props.diagnostic} />
      </CardContent>
      <ProviderActions
        provider={props.provider}
        testResult={props.testResult}
        checking={props.checking}
        onCheckTools={props.onCheckTools}
        onTest={props.onTest}
        onDiagnostic={props.onDiagnostic}
        onEdit={props.onEdit}
        onRemove={props.onRemove}
      />
    </Card>
  );
}
