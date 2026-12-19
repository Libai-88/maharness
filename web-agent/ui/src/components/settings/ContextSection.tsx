import type { ReactNode } from 'react';
import type { StatsInfo } from '../../types';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Notice, SettingsHeading } from '../settings-common';
import type { ContextSettings } from './useContextSettings';
import { useContextSettings } from './useContextSettings';
import L3CacheControls from './L3CacheControls';
import CacheHintsPanel from './CacheHintsPanel';

function NumberInput({
  id,
  value,
  unit,
  disabled,
  min,
  max,
  onBlur,
}: {
  id: string;
  value: number;
  unit: string;
  disabled: boolean;
  min: number;
  max?: number;
  onBlur: (value: number) => void;
}) {
  return (
    <div className="settings-input-unit">
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        key={value}
        defaultValue={value}
        disabled={disabled}
        onBlur={(e) => {
          const next = Number(e.target.value);
          if (next && next !== value) onBlur(next);
        }}
      />
      <span className="settings-unit" aria-hidden="true">
        {unit}
      </span>
    </div>
  );
}

function CapacityStrip({ maxTokens, maxTurns, truncations }: { maxTokens: number; maxTurns: number; truncations: number }) {
  return (
    <div className="settings-capacity-strip" aria-hidden="true">
      <span className="settings-capacity-cell">
        <b>{maxTokens.toLocaleString('en-US')}</b>
        <small>tokens · 输入容量</small>
      </span>
      <span className="settings-capacity-cell">
        <b>{maxTurns}</b>
        <small>轮 · 单次任务</small>
      </span>
      <span className="settings-capacity-cell">
        <b>{truncations}</b>
        <small>次 · 累计截断</small>
      </span>
    </div>
  );
}

function CapacityCard({ settings }: { settings: ContextSettings }) {
  const { cfg, saving, maxTokens, maxTurns, truncations, patch } = settings;
  return (
    <Card className="settings-card">
      <CardHeader>
        <CardTitle>输入与执行上限</CardTitle>
        <CardDescription>控制每轮对话可使用的历史消息量与单次任务的模型轮数。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <CapacityStrip maxTokens={maxTokens} maxTurns={maxTurns} truncations={truncations} />
        <FieldGroup>
          <Field orientation="responsive">
            <FieldContent>
              <FieldLabel htmlFor="context-max-tokens">context.maxTokens</FieldLabel>
              <FieldDescription>按模型窗口与输出预留计算可用容量；压缩保留明确约束，原始材料仍可检索。</FieldDescription>
            </FieldContent>
            <NumberInput
              id="context-max-tokens"
              value={maxTokens}
              unit="tokens"
              disabled={!cfg || saving}
              min={1}
              onBlur={(next) => {
                if (next !== maxTokens) void patch({ context: { maxTokens: next } }, `maxTokens → ${next}`);
              }}
            />
          </Field>
          <Field orientation="responsive">
            <FieldContent>
              <FieldLabel htmlFor="agent-max-turns">agent.maxTurns</FieldLabel>
              <FieldDescription>单次任务最多推进的模型轮数，超限后保留断点可继续；范围 1–200。</FieldDescription>
            </FieldContent>
            <NumberInput
              id="agent-max-turns"
              value={maxTurns}
              unit="轮"
              disabled={!cfg || saving}
              min={1}
              max={200}
              onBlur={(next) => {
                if (Number.isInteger(next) && next >= 1 && next <= 200 && next !== maxTurns)
                  void patch({ agent: { maxTurns: next } }, `maxTurns → ${next}`);
              }}
            />
          </Field>
        </FieldGroup>
      </CardContent>
    </Card>
  );
}

function CacheRow({ code, children, side }: { code: string; children: ReactNode; side: ReactNode }) {
  return (
    <Field orientation="responsive" className="settings-cache-row">
      <span className="settings-cache-code" aria-hidden="true">
        {code}
      </span>
      <FieldContent className="min-w-0">{children}</FieldContent>
      <div className="settings-cache-side">{side}</div>
    </Field>
  );
}

function CacheMeter({ percent }: { percent: number | null }) {
  const value = percent === null ? null : Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <span className="settings-cache-metric">
      <span className="settings-cache-rate">{value === null ? '命中率 —' : `命中率 ${value}%`}</span>
      <span className="settings-cache-meter" aria-hidden="true">
        <i style={{ width: `${value ?? 0}%` }} />
      </span>
    </span>
  );
}

function cacheRates(stats: StatsInfo | null) {
  const l3Known = !!stats && stats.cache.l3.realTokens + stats.cache.l3.realMissTokens > 0;
  return {
    l1: stats ? stats.cache.l1.rate : null,
    l2: stats ? stats.cache.l2.rate : null,
    l3: stats && l3Known ? stats.cache.l3.realRate : null,
  };
}

function L2TtlInput({
  value,
  percent,
  disabled,
  onPatch,
}: {
  value: number;
  percent: number | null;
  disabled: boolean;
  onPatch: (minutes: number) => void;
}) {
  return (
    <>
      <NumberInput
        id="l2-ttl"
        value={value}
        unit="分钟"
        disabled={disabled}
        min={1}
        onBlur={(next) => {
          if (next !== value) onPatch(next);
        }}
      />
      <CacheMeter percent={percent} />
    </>
  );
}

function CacheCard({ settings }: { settings: ContextSettings }) {
  const { stats, cfg, saving, l2TtlMin, l3Policy, patch } = settings;
  const rates = cacheRates(stats);
  const policyLabel = l3Policy === 'off' ? '关闭' : l3Policy === 'economy' ? '经济' : l3Policy === 'aggressive' ? '积极' : '自动';
  return (
    <Card className="settings-card settings-cache-card">
      <CardHeader>
        <CardTitle>三层缓存</CardTitle>
        <CardDescription>工具缓存保留状态范围；Provider 可复用稳定前缀。命中率来自最近统计数据。</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup className="settings-cache-shelf">
          <CacheRow
            code="L1"
            side={
              <>
                <Badge variant="outline">{stats?.cache.l1Enabled ? '可用' : '不可用'}</Badge>
                <CacheMeter percent={rates.l1} />
              </>
            }
          >
            <FieldTitle>L1 · 相似答案缓存</FieldTitle>
            <FieldDescription>
              运行时始终可用；文件高级配置 cache.semanticAnswers 控制是否参与对话（默认关闭，本页不提供开关）。
            </FieldDescription>
          </CacheRow>
          <CacheRow
            code="L2"
            side={
              <L2TtlInput
                value={l2TtlMin}
                percent={rates.l2}
                disabled={!cfg || saving}
                onPatch={(next) => void patch({ cache: { l2TtlMin: next } }, `L2 TTL → ${next} min`)}
              />
            }
          >
            <FieldLabel htmlFor="l2-ttl">L2 · 工具结果 TTL</FieldLabel>
            <FieldDescription>缓存有效期（分钟），文件变更立即失效。</FieldDescription>
          </CacheRow>
          <CacheRow
            code="L3"
            side={
              <>
                <Badge variant="outline">{policyLabel}</Badge>
                <CacheMeter percent={rates.l3} />
                <L3CacheControls settings={settings} />
              </>
            }
          >
            <FieldTitle>L3 · prompt 前缀复用</FieldTitle>
            <FieldDescription>按供应商/模型自动选择缓存提示与 TTL；前缀过短不发写入提示，网关不认识字段会自动降级并记住。</FieldDescription>
          </CacheRow>
        </FieldGroup>
        <CacheHintsPanel />
      </CardContent>
    </Card>
  );
}

const REASONING_LABELS: Record<string, string> = { auto: '自动', none: '关闭', low: '低', medium: '中', high: '高' };

function describeContext(cfg: ContextSettings['cfg'], maxTokens: number): string {
  const preset = cfg?.context.preset ?? 'auto';
  if (preset === 'standard') return '标准 32K';
  if (preset === 'long') return '长上下文 128K';
  if (preset === 'max') return '模型最大窗口';
  if (preset === 'custom') return `自定义 ${maxTokens.toLocaleString('en-US')} tokens`;
  return '跟随模型窗口（自动）';
}

/** 首屏只讲三件自动生效的事；手动参数与缓存诊断收进下方高级折叠。 */
function AutoSummaryCard({ settings }: { settings: ContextSettings }) {
  const { cfg, saving, maxTokens, patch } = settings;
  const preset = cfg?.context.preset ?? 'auto';
  const reasoning = cfg?.agent.reasoningEffort ?? 'auto';
  const customized = preset !== 'auto' || reasoning !== 'auto';
  return (
    <Card className="settings-card">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>自动模式</CardTitle>
          <Badge variant={customized ? 'default' : 'outline'}>{customized ? '已自定义' : '默认平衡配置'}</Badge>
        </div>
        <CardDescription>开箱即用：上下文、历史压缩与缓存都自动跟随模型，通常不需要调整。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="rounded-lg border border-border/70 bg-secondary/20 px-3 py-2.5">
            <p className="text-[11px] text-muted-foreground">上下文</p>
            <p className="mt-0.5 text-sm font-medium">{describeContext(cfg, maxTokens)}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">来源：{preset === 'auto' ? '自动读取上游模型窗口' : '手动锁定'}</p>
          </div>
          <div className="rounded-lg border border-border/70 bg-secondary/20 px-3 py-2.5">
            <p className="text-[11px] text-muted-foreground">思考强度</p>
            <p className="mt-0.5 text-sm font-medium">{REASONING_LABELS[reasoning] ?? '自动'}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              来源：{reasoning === 'auto' ? '自动（由模型与问题决定）' : '手动锁定'}
            </p>
          </div>
          <div className="rounded-lg border border-border/70 bg-secondary/20 px-3 py-2.5">
            <p className="text-[11px] text-muted-foreground">历史压缩</p>
            <p className="mt-0.5 text-sm font-medium">自动摘要</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">接近窗口上限才触发，原始材料仍可检索</p>
          </div>
          <div className="rounded-lg border border-border/70 bg-secondary/20 px-3 py-2.5">
            <p className="text-[11px] text-muted-foreground">缓存</p>
            <p className="mt-0.5 text-sm font-medium">自动策略</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">按供应商与模型自动选择前缀缓存与 TTL</p>
          </div>
        </div>
        {customized && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!cfg || saving}
              onClick={() =>
                void patch({ context: { preset: 'auto', maxTokens: 60_000 }, agent: { reasoningEffort: 'auto' } }, '已恢复全自动配置')
              }
            >
              恢复自动
            </Button>
            <span className="text-xs text-muted-foreground">恢复后跟随模型窗口，思考强度交回自动。</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function ContextSection() {
  const settings = useContextSettings();
  return (
    <>
      <SettingsHeading index="03" title="对话与上下文" description="默认全自动：跟随模型窗口、自动压缩历史、自动选择缓存策略。" />
      {settings.savedTip && <Notice>{settings.savedTip}</Notice>}
      {settings.error && <Notice ok={false}>{settings.error}</Notice>}
      {!settings.cfg && !settings.error && <Skeleton className="h-32" />}
      {settings.cfg && <AutoSummaryCard settings={settings} />}
      <details data-testid="context-advanced-params" className="rounded-xl border border-border/70 bg-card px-4 py-3">
        <summary className="cursor-pointer select-none text-sm text-muted-foreground">高级参数：手动指定上下文上限、轮数与历史容量</summary>
        <div className="flex flex-col gap-4 pt-4">
          <CapacityCard settings={settings} />
        </div>
      </details>
      <details data-testid="context-advanced-cache" className="rounded-xl border border-border/70 bg-card px-4 py-3">
        <summary className="cursor-pointer select-none text-sm text-muted-foreground">高级诊断：三层缓存策略与命中率</summary>
        <div className="flex flex-col gap-4 pt-4">
          <CacheCard settings={settings} />
        </div>
      </details>
    </>
  );
}
