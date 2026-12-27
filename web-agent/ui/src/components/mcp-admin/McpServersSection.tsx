import { useState } from 'react';
import { PlugZap, RefreshCw, RotateCcw, Save } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { McpReconnectConfig, McpServerAdminItem } from '../../mcp-admin-api';

interface Props {
  servers: McpServerAdminItem[];
  selectedName: string | null;
  onSelect: (name: string) => void;
  busyKey: string | null;
  onReconnect: (name: string) => void;
  onResetRetry: (name: string) => void;
  onUpdatePolicy: (name: string, input: { approval?: boolean; prompts?: string[]; reconnect?: Partial<McpReconnectConfig> }) => void;
}

const STATE_BADGE: Record<string, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  connected: { label: '已连接', variant: 'default' },
  connecting: { label: '连接中', variant: 'secondary' },
  error: { label: '异常', variant: 'destructive' },
  'auth-required': { label: '需认证', variant: 'outline' },
  disabled: { label: '已停用', variant: 'outline' },
};

function NumberField({
  label,
  value,
  min,
  max,
  step,
  ariaLabel,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max?: number;
  step?: number;
  ariaLabel: string;
  onChange: (n: number) => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span>{label}</span>
      <Input
        type="number"
        min={min}
        max={max}
        step={step}
        className="h-8 w-20"
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

function ReconnectFormGrid({
  server,
  draft,
  setDraft,
  disabled,
  onSave,
}: {
  server: McpServerAdminItem;
  draft: McpReconnectConfig;
  setDraft: (c: McpReconnectConfig) => void;
  disabled: boolean;
  onSave: () => void;
}) {
  return (
    <div className="mt-3 grid gap-3 sm:grid-cols-4">
      <div className="flex items-center gap-2 font-normal">
        <Switch checked={draft.auto} onCheckedChange={(v) => setDraft({ ...draft, auto: v })} aria-label={`${server.name} 开启自动重连`} />
        <span>启用自动重连</span>
      </div>
      <NumberField
        label="上限"
        min={1}
        max={50}
        value={draft.maxAttempts}
        ariaLabel={`${server.name} 最大重连次数`}
        onChange={(n) => setDraft({ ...draft, maxAttempts: n || 5 })}
      />
      <NumberField
        label="退避 ms"
        min={200}
        step={500}
        value={draft.backoffMs}
        ariaLabel={`${server.name} 基础退避毫秒`}
        onChange={(n) => setDraft({ ...draft, backoffMs: n || 2000 })}
      />
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onSave}>
        保存退避策略
      </Button>
    </div>
  );
}

function ReconnectControls({
  server,
  onUpdatePolicy,
  disabled,
}: {
  server: McpServerAdminItem;
  onUpdatePolicy: Props['onUpdatePolicy'];
  disabled: boolean;
}) {
  const [draft, setDraft] = useState<McpReconnectConfig>(server.reconnect);
  return (
    <details className="rounded-md border bg-muted/20 px-3 py-2 text-xs">
      <summary className="cursor-pointer font-medium">
        自动重连与退避设置 {server.reconnect.auto ? `（已开启 · 最多 ${server.reconnect.maxAttempts} 次）` : '（未开启）'}
      </summary>
      <ReconnectFormGrid
        server={server}
        draft={draft}
        setDraft={setDraft}
        disabled={disabled}
        onSave={() => onUpdatePolicy(server.name, { reconnect: draft })}
      />
    </details>
  );
}

function ServerCardHeader({
  server,
  busyKey,
  onSelect,
  onReconnect,
  onUpdatePolicy,
}: Omit<Props, 'servers' | 'selectedName' | 'onResetRetry'> & { server: McpServerAdminItem }) {
  const badge = STATE_BADGE[server.state] ?? { label: server.state, variant: 'outline' as const };
  const serverBusy = busyKey?.includes(`:${server.name}`);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button
        type="button"
        className="flex flex-wrap items-center gap-2 text-left font-medium text-sm hover:underline"
        onClick={() => onSelect(server.name)}
      >
        <PlugZap className="size-4 text-primary" />
        {server.name}
        <Badge variant="outline">{server.type}</Badge>
        <Badge variant={badge.variant}>{badge.label}</Badge>
        <span className="text-muted-foreground text-xs">工具 {server.toolCount}</span>
      </button>
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-2 text-xs">
          <Switch
            checked={server.approval}
            disabled={serverBusy}
            aria-label={`${server.name} 默认需要审批`}
            onCheckedChange={(checked) => onUpdatePolicy(server.name, { approval: checked })}
          />
          <span>默认审批</span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busyKey !== null}
          onClick={() => onReconnect(server.name)}
          data-testid={`mcp-reconnect-${server.name}`}
        >
          <RefreshCw className={`size-3.5 ${busyKey === `reconnect:${server.name}` ? 'animate-spin' : ''}`} />
          立即重连
        </Button>
      </div>
    </div>
  );
}

function ServerMetaBadges({ server }: { server: McpServerAdminItem }) {
  return (
    <>
      <p className="truncate font-mono text-muted-foreground text-xs">
        {server.url ?? `${server.command ?? ''} ${(server.args ?? []).join(' ')}`}
      </p>
      <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
        {server.envKeys.map((k) => (
          <Badge key={`env:${k}`} variant="outline">
            env: {k}（值已隐藏）
          </Badge>
        ))}
        {server.headerKeys.map((k) => (
          <Badge key={`hdr:${k}`} variant="outline">
            header: {k}（值已隐藏）
          </Badge>
        ))}
        {server.error ? <span className="text-destructive">{server.error}</span> : null}
      </div>
    </>
  );
}

function PromptAllowlistRow({
  server,
  busyKey,
  onUpdatePolicy,
  onResetRetry,
}: Omit<Props, 'servers' | 'selectedName' | 'onSelect' | 'onReconnect'> & { server: McpServerAdminItem }) {
  const [promptsText, setPromptsText] = useState(server.prompts.join(', '));
  return (
    <div className="flex flex-wrap items-end gap-2 text-xs">
      <div className="min-w-60 flex-1">
        <Label htmlFor={`prompts-${server.name}`} className="mb-1 block text-xs">
          Prompt 读取白名单（逗号分隔，留空则禁读远程 Prompt）
        </Label>
        <Input
          id={`prompts-${server.name}`}
          value={promptsText}
          onChange={(e) => setPromptsText(e.target.value)}
          placeholder="如 daily-summary, release-notes"
        />
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busyKey !== null}
        onClick={() =>
          onUpdatePolicy(server.name, {
            prompts: promptsText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          })
        }
      >
        <Save className="size-3.5" />
        保存白名单
      </Button>
      {server.autoRetry ? (
        <Button type="button" size="sm" variant="ghost" disabled={busyKey !== null} onClick={() => onResetRetry(server.name)}>
          <RotateCcw className="size-3.5" />
          {server.autoRetry.exhausted ? '已达重试上限 · 点击复位' : `退避中(${server.autoRetry.attempts}) · 复位`}
        </Button>
      ) : null}
    </div>
  );
}

function ServerCard(props: Omit<Props, 'servers'> & { server: McpServerAdminItem }) {
  return (
    <article
      className={`flex flex-col gap-3 rounded-lg border p-4 transition-colors ${props.selectedName === props.server.name ? 'border-primary ring-1 ring-primary/30' : 'hover:border-muted-foreground/40'}`}
      data-testid={`mcp-server-card-${props.server.name}`}
    >
      <ServerCardHeader {...props} server={props.server} />
      <ServerMetaBadges server={props.server} />
      <PromptAllowlistRow {...props} server={props.server} />
      <ReconnectControls server={props.server} onUpdatePolicy={props.onUpdatePolicy} disabled={props.busyKey !== null} />
    </article>
  );
}

export default function McpServersSection(props: Props) {
  if (props.servers.length === 0) {
    return (
      <p className="py-6 text-center text-muted-foreground text-sm">尚未配置 MCP 服务器。可在高级配置中声明 mcp.servers 后返回此处管理。</p>
    );
  }
  return (
    <div className="grid gap-3">
      {props.servers.map((server) => (
        <ServerCard key={server.name} {...props} server={server} />
      ))}
    </div>
  );
}
