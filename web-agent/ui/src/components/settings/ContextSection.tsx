import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Notice, SettingsHeading } from '../settings-common';
import CodeModeCard from './CodeModeCard';
import type { ContextSettings } from './useContextSettings';
import { useContextSettings } from './useContextSettings';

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

const REASONING_LABELS: Record<string, string> = { auto: '自动', none: '关闭', low: '低', medium: '中', high: '高' };

function describeContext(cfg: ContextSettings['cfg'], maxTokens: number): string {
  const preset = cfg?.context.preset ?? 'auto';
  if (preset === 'standard') return '标准 32K';
  if (preset === 'long') return '长上下文 128K';
  if (preset === 'max') return '模型最大窗口';
  if (preset === 'custom') return `自定义 ${maxTokens.toLocaleString('en-US')} tokens`;
  return '跟随模型窗口（自动）';
}

/** 首屏只讲自动生效的事；手动容量参数收进下方高级折叠，缓存策略归口「缓存与成本」。 */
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
            <p className="mt-0.5 text-[11px] text-muted-foreground">按供应商与模型自动选择；高级策略在「缓存与成本」统一管理</p>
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
      <SettingsHeading
        index="03"
        title="对话与上下文"
        description="默认全自动：跟随模型窗口、自动压缩历史、自动选择缓存策略；手动容量参数在下方高级折叠。"
      />
      {settings.savedTip && <Notice>{settings.savedTip}</Notice>}
      {settings.error && <Notice ok={false}>{settings.error}</Notice>}
      {!settings.cfg && !settings.error && <Skeleton className="h-32" />}
      {settings.cfg && <AutoSummaryCard settings={settings} />}
      <details data-testid="context-advanced-params" className="rounded-xl border border-border/70 bg-card px-4 py-3">
        <summary className="cursor-pointer select-none text-sm text-muted-foreground">
          高级参数：上下文上限、单次任务轮数与 Code-Mode 脚本编排
        </summary>
        <div className="flex flex-col gap-4 pt-4">
          <CapacityCard settings={settings} />
          {settings.cfg && <CodeModeCard settings={settings} />}
        </div>
      </details>
    </>
  );
}
