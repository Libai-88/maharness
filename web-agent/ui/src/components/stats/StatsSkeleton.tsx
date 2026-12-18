/** 加载骨架：按账页与双栏账本的结构占位，不显示任何假读数。 */
export default function StatsSkeleton() {
  return (
    <div className="stats-skeleton" aria-hidden="true">
      <div className="stats-skel-ledger">
        {Array.from({ length: 5 }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 纯占位骨架，没有业务实体
          <div className="stats-skel-cell" key={index}>
            <span className="stats-skel-line stats-skel-line--sm" />
            <span className="stats-skel-line stats-skel-line--lg" />
            <span className="stats-skel-line stats-skel-line--md" />
          </div>
        ))}
      </div>
      <div className="stats-skel-pair">
        {Array.from({ length: 2 }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 纯占位骨架，没有业务实体
          <div className="stats-skel-panel" key={index}>
            <span className="stats-skel-line stats-skel-line--md" />
            <span className="stats-skel-line stats-skel-line--xl" />
            <span className="stats-skel-line stats-skel-line--full" />
          </div>
        ))}
      </div>
    </div>
  );
}
