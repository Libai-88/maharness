import { useEffect, useState } from 'react';
import DOMPurify from 'dompurify';
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block';
import { Skeleton } from '@/components/ui/skeleton';

export default function PluginExtras({ pluginId }: { pluginId: string }) {
  const [panel, setPanel] = useState<{ title: string; html: string } | null>(null);
  const [config, setConfig] = useState<{ config: Record<string, unknown>; schema?: Record<string, unknown> } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setPanel(null);
    setConfig(null);
    setLoading(true);
    void Promise.allSettled([
      fetch(`/api/plugins/${pluginId}/panel`).then((response) => (response.ok ? response.json() : null)),
      fetch(`/api/plugins/${pluginId}/config`).then((response) => (response.ok ? response.json() : null)),
    ]).then(([panelResult, configResult]) => {
      if (!alive) return;
      if (panelResult.status === 'fulfilled' && panelResult.value?.html) setPanel(panelResult.value);
      if (configResult.status === 'fulfilled' && configResult.value) setConfig(configResult.value);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [pluginId]);

  if (loading) {
    return (
      <div className="plugins-extra-loading" aria-hidden="true">
        <Skeleton className="h-24 rounded-xl" />
      </div>
    );
  }

  return (
    <>
      {config && (Object.keys(config.config ?? {}).length > 0 || config.schema) && (
        <section className="plugins-extra-card">
          <header className="plugins-extra-head">
            <h3 className="plugins-extra-title">配置</h3>
            {config.schema && <p className="plugins-extra-meta">{Object.keys(config.schema).length} 个配置项</p>}
          </header>
          <CodeBlock size="sm" className="plugins-code-block">
            <CodeBlockContent wrap>{JSON.stringify(config.config ?? {}, null, 2)}</CodeBlockContent>
          </CodeBlock>
        </section>
      )}
      {panel && (
        <section className="plugins-extra-card plugins-panel-card">
          <header className="plugins-extra-head">
            <h3 className="plugins-extra-title">{panel.title}</h3>
          </header>
          <div className="plugins-panel-body">
            {/* biome-ignore lint/security/noDangerouslySetInnerHtml: 面板 HTML 先经 DOMPurify 消毒 */}
            <div className="min-w-0 wrap-break-word" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(panel.html) }} />
          </div>
        </section>
      )}
    </>
  );
}
