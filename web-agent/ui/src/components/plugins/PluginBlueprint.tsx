import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block';

export const PLUGIN_BLUEPRINT_SAMPLE =
  'plugins/clock/plugin.json\n{ "id": "clock", "name": "时钟工具", "version": "0.1.0", "entry": "index.ts", "enabled": true }';

export default function PluginBlueprint() {
  const copySample = async () => {
    try {
      await navigator.clipboard.writeText(PLUGIN_BLUEPRINT_SAMPLE);
      toast.success('示例已复制');
    } catch {
      toast.error('复制失败，请手动选择示例内容');
    }
  };

  return (
    <section className="plugins-blueprint" aria-labelledby="plugins-blueprint-title">
      <div className="plugins-blueprint-copy">
        <p className="plugins-eyebrow" aria-hidden="true">
          蓝图 · 现场扩展
        </p>
        <h2 id="plugins-blueprint-title" className="plugins-blueprint-title">
          现场扩展
        </h2>
        <p className="plugins-blueprint-desc">
          {'用户插件保存在 '}
          <code className="plugins-inline-code">plugins/</code>
          {' 中，保存后自动重载。'}
          <code className="plugins-inline-code">core/</code>
          {' 内置插件的改动需要重载或重启服务。'}
        </p>
      </div>
      <div className="plugins-blueprint-code">
        <div className="plugins-blueprint-code-head">
          <span className="plugins-blueprint-code-label">示例文件</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="plugins-copy-btn"
            aria-label="复制示例"
            onClick={() => void copySample()}
          >
            <Copy aria-hidden="true" />
            复制示例
          </Button>
        </div>
        <CodeBlock size="sm" className="plugins-code-block">
          <CodeBlockContent wrap>{PLUGIN_BLUEPRINT_SAMPLE}</CodeBlockContent>
        </CodeBlock>
      </div>
    </section>
  );
}
