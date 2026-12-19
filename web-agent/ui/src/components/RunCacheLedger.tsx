import type { RunInfo } from '../run-info';

function money(value: number): string {
  const sign = value < 0 ? '-' : '';
  return `${sign}$${Math.abs(value).toFixed(4)}`;
}

function count(value: number | undefined): string {
  return (value ?? 0).toLocaleString('zh-CN');
}

/** 运行检修台缓存账本：单次运行的缓存命中、写入溢价与净节省回执。 */
export default function RunCacheLedger({ run }: { run: RunInfo }) {
  const feedback = run.cacheFeedback;
  const hasAny =
    feedback !== undefined ||
    run.tokensCached !== undefined ||
    run.tokensCacheMiss !== undefined ||
    run.cacheWriteTokens !== undefined ||
    run.cacheGrossSaved !== undefined ||
    run.cacheNetSaved !== undefined;
  if (!hasAny) return null;
  const netSaved = run.cacheNetSaved ?? 0;
  const reported = feedback?.reported ?? 0;
  const absent = feedback?.absent ?? 0;
  return (
    <section aria-label="缓存账本" className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-medium">缓存账本</h3>
        <span className={netSaved < 0 ? 'font-mono text-destructive' : 'font-mono text-foreground'}>净节省 {money(netSaved)}</span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground">
        <span>命中 {count(run.tokensCached)}</span>
        <span>未命中 {count(run.tokensCacheMiss)}</span>
        <span>写入 {count(run.cacheWriteTokens)}</span>
        <span>写入溢价 {money(run.cacheWritePremium ?? 0)}</span>
        <span>毛节省 {money(run.cacheGrossSaved ?? 0)}</span>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {reported + absent > 0 ? `供应商缓存反馈：有 ${reported} 次 / 无 ${absent} 次` : '尚无供应商缓存反馈，以上为本地估算口径'}
        {netSaved < 0 && ' · 负收益：写入溢价高于命中节省'}
      </p>
    </section>
  );
}
