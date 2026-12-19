import { Check, MoreHorizontal, X } from 'lucide-react';
import type { ProviderDiagnostic, ProviderInfo } from '../../types';
import { ToolCapabilityBadge, ToolCapabilityDetails } from '../ProviderToolCapability';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
      <CardDescription className="truncate">默认模型 · {provider.model}</CardDescription>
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
  return (
    <div className="provider-badges flex flex-wrap gap-2">
      <Badge variant={connected ? 'secondary' : 'outline'}>
        {connected ? (isDefault ? '已配置 · 默认' : '已配置') : !provider.enabled ? '已停用' : '未配置密钥'}
      </Badge>
      {(provider.models ?? []).some((model) => !!model.vision) && <Badge variant="outline">视觉资料</Badge>}
      <ToolCapabilityBadge provider={provider} />
    </div>
  );
}

/** 主卡只露状态；密钥、地址、协议、价格与工具说明统一收进「详情与诊断」。 */
function ProviderDetails({ provider }: Pick<ProviderCardProps, 'provider'>) {
  return (
    <details className="provider-details rounded-lg border border-border/70 bg-secondary/15 px-3 py-2">
      <summary className="cursor-pointer select-none text-xs text-muted-foreground">详情与诊断（密钥、地址、价格、工具能力）</summary>
      <div className="flex flex-col gap-3 pt-3">
        <p className="break-all font-mono text-xs text-muted-foreground">{provider.baseUrl}</p>
        <dl className="provider-param-grid">
          {[
            ['API Key', provider.apiKeyMasked || '—'],
            ['协议', provider.protocol ?? 'openai'],
            ['输入价格 / 1M tokens', `$${provider.priceIn ?? '?'}`],
            ['输出价格 / 1M tokens', `$${provider.priceOut ?? '?'}`],
          ].map(([label, value]) => (
            <div key={label} className="provider-param">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <ToolCapabilityDetails provider={provider} />
      </div>
    </details>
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
      <div className="ml-auto flex items-center gap-2">
        {testResult && !testResult.pending && (
          <Badge variant={testResult.ok ? 'secondary' : 'destructive'} className="provider-test-result">
            {testResult.ok ? <Check /> : <X />}
            {testResult.ms ? `${testResult.ms}ms` : testResult.ok ? '成功' : '失败'}
          </Badge>
        )}
        <Button variant="outline" size="sm" onClick={onEdit}>
          编辑
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`更多操作 ${provider.label}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem disabled={testResult?.pending} onSelect={onTest}>
              {testResult?.pending && <Spinner data-icon="inline-start" />}验证密钥
            </DropdownMenuItem>
            <DropdownMenuItem disabled={checking} onSelect={onCheckTools}>
              {checking && <Spinner data-icon="inline-start" />}检测工具调用（一次模型请求）
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onDiagnostic}>诊断</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onRemove}>
              删除
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </CardFooter>
  );
}

export function ProviderCard(props: ProviderCardProps) {
  const state = props.provider.health?.authFailed ? 'error' : !props.provider.enabled ? 'off' : 'ready';
  const diagnostic = props.diagnostic;
  return (
    <Card className="settings-card provider-card" data-state={state}>
      <ProviderHeader provider={props.provider} toggling={props.toggling} onToggle={props.onToggle} />
      <CardContent className="flex flex-col gap-3">
        <ProviderBadges provider={props.provider} isDefault={props.isDefault} />
        {diagnostic && (
          <Notice ok={diagnostic.issues.length === 0}>
            配置：{diagnostic.configured.baseUrl && diagnostic.configured.apiKey && diagnostic.configured.defaultModel ? '完整' : '不完整'}{' '}
            · 模型 {diagnostic.models.length} 个 · {diagnostic.issues.length ? diagnostic.issues.join('；') : '未发现问题'}
          </Notice>
        )}
        <ProviderDetails provider={props.provider} />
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
