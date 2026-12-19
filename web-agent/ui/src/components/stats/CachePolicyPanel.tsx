import { Input } from '@/components/ui/input';
import CacheHintsPanel from '../settings/CacheHintsPanel';
import L3CacheControls from '../settings/L3CacheControls';
import { useContextSettings, type ContextSettings } from '../settings/useContextSettings';

function l3PolicyLabel(policy: string): string {
  if (policy === 'off') return '关闭';
  if (policy === 'economy') return '经济';
  if (policy === 'aggressive') return '积极';
  return '自动';
}

function L2TtlRow({ settings }: { settings: ContextSettings }) {
  const { cfg, saving, l2TtlMin, patch } = settings;
  return (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div>
        <p className="text-sm font-medium">L2 · 工具结果缓存有效期</p>
        <p className="text-xs text-muted-foreground">缓存有效期（分钟），文件变更立即失效。</p>
      </div>
      <div className="flex items-center gap-2">
        <Input
          id="cache-l2-ttl"
          aria-label="L2 · 工具结果 TTL"
          type="number"
          min={1}
          key={l2TtlMin}
          defaultValue={l2TtlMin}
          disabled={!cfg || saving}
          className="w-28"
          onBlur={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next) && next > 0 && next !== l2TtlMin) {
              void patch({ cache: { l2TtlMin: next } }, `L2 TTL → ${next} min`);
            }
          }}
        />
        <span className="text-xs text-muted-foreground">分钟</span>
      </div>
    </div>
  );
}

function CachePolicyBody({ settings }: { settings: ContextSettings }) {
  return (
    <div className="flex flex-col gap-4 pt-4">
      <L2TtlRow settings={settings} />
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">L3 · prompt 前缀复用策略</p>
        <p className="text-xs text-muted-foreground">
          按供应商/模型自动选择缓存提示与 TTL；前缀过短不发写入提示，网关不认识字段会自动降级并记住。
        </p>
        <L3CacheControls settings={settings} />
      </div>
      <CacheHintsPanel />
    </div>
  );
}

/** 缓存策略统一归口「缓存与成本」：默认自动，详细控制收进折叠。 */
export default function CachePolicyPanel() {
  const settings = useContextSettings({ pollStats: false });
  const { l2TtlMin, l3Policy, error } = settings;
  return (
    <section className="stats-panel stats-policy" aria-labelledby="stats-policy-title" data-testid="cache-policy-panel">
      <header className="stats-panel-head">
        <div className="stats-panel-heading">
          <p className="stats-panel-kicker">策略 · 自动优先</p>
          <h2 id="stats-policy-title" className="stats-panel-title">
            缓存策略
          </h2>
          <p className="stats-panel-desc">默认自动跟随供应商与模型；L2 有效期、L3 前缀策略与降级记忆都在这里统一管理。</p>
        </div>
      </header>
      <div className="p-4">
        {error && (
          <p role="alert" className="mb-3 text-xs text-destructive">
            {error}
          </p>
        )}
        <details className="rounded-lg border border-border/70 bg-card/40 px-4 py-3" data-testid="cache-policy-details">
          <summary className="cursor-pointer select-none text-sm text-muted-foreground">
            高级缓存策略（L2 有效期 / L3 策略 / 降级记忆） · 当前：L2 {l2TtlMin} 分钟 · L3 {l3PolicyLabel(l3Policy)}
          </summary>
          <CachePolicyBody settings={settings} />
        </details>
      </div>
    </section>
  );
}
