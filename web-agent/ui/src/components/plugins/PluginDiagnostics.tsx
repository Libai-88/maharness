import type { PluginDiagnostic } from '../../types';

const KIND_LABEL: Record<PluginDiagnostic['kind'], string> = {
  conflict: '冲突',
  load: '加载',
  dependency: '依赖',
  rollback: '回滚',
};

export default function PluginDiagnostics({ diagnostics }: { diagnostics: PluginDiagnostic[] }) {
  if (diagnostics.length === 0) return null;

  return (
    <section className="plugins-diagnostics" role="status" aria-label="加载诊断">
      <header className="plugins-diagnostics-head">
        <p className="plugins-diagnostics-title">加载诊断</p>
        <span className="plugins-diagnostics-count" aria-hidden="true">
          {diagnostics.length} 条
        </span>
      </header>
      <ul className="plugins-diagnostics-list">
        {diagnostics.map((diagnostic) => (
          <li className="plugins-diagnostic" key={`${diagnostic.id}|${diagnostic.message}`}>
            {KIND_LABEL[diagnostic.kind] && (
              <span className="plugins-diag-kind" data-kind={diagnostic.kind}>
                {KIND_LABEL[diagnostic.kind]}
              </span>
            )}
            <p className="plugins-diag-text">
              <span className="plugins-diag-message">{diagnostic.message}</span>
              {diagnostic.suggestion && <span className="plugins-diag-suggestion"> · {diagnostic.suggestion}</span>}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
