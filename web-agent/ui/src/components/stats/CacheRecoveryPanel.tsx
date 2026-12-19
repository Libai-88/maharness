import { money } from '../../voice';
import type { StatsInfo } from '../../types';
import { clampPercent, format, percent } from './stats-utils';
import { CacheReceipt, ProviderLedger } from './CacheLedger';
import CacheInsights from './CacheInsights';
import CacheRunLedger from './CacheRunLedger';

interface LayerView {
  code: 'L1' | 'L2' | 'L3';
  name: string;
  desc: string;
  rate: number | null;
  hits: number;
  detail: string;
  status: string;
  tone: 'moss' | 'gold' | 'muted';
  available: boolean;
  ariaLabel: string;
  emptyKind: 'disabled' | 'dash';
  emptyText: string;
}

function l1Layer(cache: StatsInfo['cache']): LayerView {
  const enabled = cache.l1Enabled;
  return {
    code: 'L1',
    name: '语义问答',
    desc: '字符 bigram · Dice 相似度',
    rate: enabled ? cache.l1.rate : null,
    hits: cache.l1.hits,
    detail: `阈值 ≥ ${(cache.l1Threshold ?? 0.58).toFixed(2)} · ${enabled ? '已启用' : '已关闭'}`,
    status: enabled ? '累计' : '已关闭',
    tone: enabled ? 'moss' : 'muted',
    available: enabled,
    ariaLabel: enabled ? `L1 语义缓存命中率 ${percent(cache.l1.rate)}` : 'L1 语义缓存命中率 已关闭',
    emptyKind: 'disabled',
    emptyText: '已关闭',
  };
}

function l2Layer(cache: StatsInfo['cache']): LayerView {
  return {
    code: 'L2',
    name: '工具结果',
    desc: '工具与参数哈希 · 文件变更校验',
    rate: cache.l2.rate,
    hits: cache.l2.hits,
    detail: `有效期 ${cache.l2TtlMin ?? 30} 分钟 · 重复调用不重算`,
    status: '累计',
    tone: 'moss',
    available: true,
    ariaLabel: `L2 工具结果命中率 ${percent(cache.l2.rate)}`,
    emptyKind: 'disabled',
    emptyText: '已关闭',
  };
}

function l3FeedbackNote(cache: StatsInfo['cache']): string {
  const reported = cache.l3.reportedRequests;
  if (reported === undefined) return '';
  const zeroHits = Math.max(0, reported - cache.l3.realHits);
  return ` · 有反馈 ${format(reported)} 次（覆盖 ${percent(cache.l3.feedbackCoverage ?? 0)}）· 0 命中 ${format(zeroHits)} 次`;
}

/** 仅当确有带 usage 的 provider 反馈时才展示“净节省（已扣写入溢价）”，
 *  否则路由层默认 netSaved:0 会被误读成真实净省。 */
function hasNetSaving(cache: StatsInfo['cache']): boolean {
  const hasReal = (cache.l3.realTokens ?? 0) + (cache.l3.realMissTokens ?? 0) > 0;
  return cache.l3.netSaved !== undefined && hasReal && (cache.l3.reportedRequests ?? 0) > 0;
}

function l3DetailText(cache: StatsInfo['cache'], hasReal: boolean): string {
  if (!hasReal) return `暂无真实反馈 · 本地估算 ${format(cache.l3.tokens)} tokens`;
  const saved = hasNetSaving(cache) ? ` · 净省 ${money(cache.l3.netSaved ?? 0)}` : '';
  return `真实命中 ${format(cache.l3.realTokens)} tokens${l3FeedbackNote(cache)}${saved}`;
}

function l3Layer(cache: StatsInfo['cache']): LayerView {
  const hasReal = (cache.l3.realTokens ?? 0) + (cache.l3.realMissTokens ?? 0) > 0;
  return {
    code: 'L3',
    name: 'prompt 前缀',
    desc: 'Provider KV cache 复用',
    rate: hasReal ? cache.l3.realRate : null,
    hits: cache.l3.realHits,
    detail: l3DetailText(cache, hasReal),
    status: hasReal ? '真实反馈' : '本地估算',
    tone: hasReal ? 'moss' : 'gold',
    available: hasReal,
    ariaLabel: hasReal ? `L3 prompt 前缀命中率 ${percent(cache.l3.realRate)}` : 'L3 prompt 前缀命中率 暂无真实反馈',
    emptyKind: 'dash',
    emptyText: '—',
  };
}

function layerViews(cache: StatsInfo['cache']): LayerView[] {
  return [l1Layer(cache), l2Layer(cache), l3Layer(cache)];
}

function LayerGauge({ layer }: { layer: LayerView }) {
  const width = clampPercent(layer.rate);
  return (
    <div className="stats-gauge" role="img" aria-label={layer.ariaLabel}>
      <div className="stats-gauge-scale" aria-hidden="true">
        {[100, 75, 50, 25, 0].map((tick) => (
          <span key={tick}>{tick}</span>
        ))}
      </div>
      <div className="stats-gauge-tube" data-empty={!layer.available} data-kind={layer.emptyKind}>
        {layer.available && <span className="stats-gauge-fill" style={{ height: `${width}%` }} />}
        {!layer.available && (
          <span className="stats-gauge-empty" data-kind={layer.emptyKind} aria-hidden="true">
            {layer.emptyKind === 'dash' ? layer.emptyText : null}
          </span>
        )}
      </div>
    </div>
  );
}

function CacheLayer({ layer }: { layer: LayerView }) {
  const value = layer.rate === null ? layer.emptyText : percent(layer.rate);
  return (
    <div className="stats-layer" data-tone={layer.tone}>
      <div className="stats-layer-head">
        <div className="stats-layer-ident">
          <span className="stats-layer-code">{layer.code}</span>
          <div className="stats-layer-titles">
            <h3 className="stats-layer-name">{layer.name}</h3>
            <p className="stats-layer-desc">{layer.desc}</p>
          </div>
        </div>
        <span className="stats-layer-status">{layer.status}</span>
      </div>
      <div className="stats-layer-body">
        <LayerGauge layer={layer} />
        <div className="stats-layer-readout">
          <span className="stats-layer-rate" data-empty={!layer.available}>
            {value}
          </span>
          <p className="stats-layer-hits">命中 {format(layer.hits)} 次</p>
        </div>
      </div>
      <p className="stats-layer-detail">{layer.detail}</p>
    </div>
  );
}

export default function CacheRecoveryPanel({ cache }: { cache: StatsInfo['cache'] }) {
  const layers = layerViews(cache);
  const providers = cache.l3.byProvider ?? [];
  const runs = cache.l3.byRun ?? [];
  const hasNet = hasNetSaving(cache);
  return (
    <section className="stats-panel stats-recovery" aria-labelledby="stats-recovery-title">
      <header className="stats-panel-head">
        <div className="stats-panel-heading">
          <p className="stats-panel-kicker">回收账</p>
          <h2 id="stats-recovery-title" className="stats-panel-title">
            三层缓存
          </h2>
          <p className="stats-panel-desc">命中率越高，重复计算与模型调用越少。</p>
        </div>
        <CacheReceipt cache={cache} hasNet={hasNet} />
      </header>
      <div className="stats-layers">
        {layers.map((layer) => (
          <CacheLayer key={layer.code} layer={layer} />
        ))}
      </div>
      {cache.l3.insights && <CacheInsights insights={cache.l3.insights} />}
      {runs.length > 0 && <CacheRunLedger runs={runs} />}
      {providers.length > 0 && <ProviderLedger providers={providers} />}
    </section>
  );
}
