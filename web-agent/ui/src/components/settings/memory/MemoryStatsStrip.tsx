import type { MemoryStatsWire } from '@/generated/contracts';

export default function MemoryStatsStrip({ stats }: { stats?: MemoryStatsWire }) {
  const pending = (stats?.expired ?? 0) + (stats?.revoked ?? 0);
  const cells = [
    { value: stats ? `${stats.total} / ${stats.limits.factsPerTenant}` : '—', label: '条 · 记忆占用 / 上限' },
    { value: stats ? String(stats.pinned) : '—', label: '条 · 已置顶' },
    { value: stats ? `${stats.blocks} / ${stats.limits.blocksPerTenant}` : '—', label: '块 · 核心记忆' },
    { value: stats ? String(pending) : '—', label: '条 · 过期或已撤回' },
  ];
  return (
    <div className="settings-capacity-strip" data-testid="memory-stats-strip">
      {cells.map((cell) => (
        <span key={cell.label} className="settings-capacity-cell">
          <b>{cell.value}</b>
          <small>{cell.label}</small>
        </span>
      ))}
    </div>
  );
}
