/**
 * RailSection.tsx —— 一段目录
 *
 * 切签用「小字 + 发丝线 + 真实计数」代替灰标题；置顶粗头 / 最近实线 / 归档虚线，
 * 不读文字也能分出层次。计数是装饰（aria-hidden），不进可访问名。
 */
import type { ReactNode } from 'react';

export default function RailSection({
  label,
  bucket,
  count,
  children,
}: {
  label: string;
  bucket: 'pinned' | 'recent' | 'archived';
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="ms-sec" data-bucket={bucket}>
      <div className="ms-cut">
        <span className="ms-cut-label">{label}</span>
        <span className="ms-cut-line" aria-hidden="true" />
        <span className="ms-cut-count" aria-hidden="true">
          {count}
        </span>
      </div>
      <ul className="ms-list">{children}</ul>
    </section>
  );
}
