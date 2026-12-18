interface Props {
  total: number;
  running: number;
  attention: number;
}

export default function PluginsHeader({ total, running, attention }: Props) {
  return (
    <header className="plugins-masthead">
      <div className="plugins-masthead-row">
        <div className="plugins-masthead-copy">
          <p className="plugins-eyebrow" aria-hidden="true">
            扩展 · 工具墙
          </p>
          <h1 className="plugins-title">插件管理</h1>
          <p className="plugins-lede">谁在出力、谁在待命、谁需要修理，一面墙看清所有扩展。</p>
        </div>
        <p className="plugins-hint">
          开关启停 <span aria-hidden="true">·</span> <span aria-hidden="true">↻</span> 重载单件
        </p>
      </div>
      {total > 0 && (
        <dl className="plugins-readouts" aria-label="插件读数">
          <div className="plugins-readout">
            <dt>共</dt>
            <dd>
              <b>{total}</b>
              <span>件</span>
            </dd>
          </div>
          <div className="plugins-readout">
            <dt>运行中</dt>
            <dd>
              <b>{running}</b>
            </dd>
          </div>
          <div className="plugins-readout" data-attention={attention > 0 ? 'true' : 'false'}>
            <dt>需照看</dt>
            <dd>
              <b>{attention}</b>
            </dd>
          </div>
        </dl>
      )}
    </header>
  );
}
