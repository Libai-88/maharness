import { ExternalLink, RefreshCw } from 'lucide-react';
import type { PluginNavItem } from '../../types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { PluginStatusPayload } from './usePluginStatus';

/** 信任等级明示（SEC-05）：三种渲染形态的隔离语义直接展示在页头，不依赖用户记忆 */
const TRUST_LABEL: Record<PluginNavItem['mode'], { text: string; title: string }> = {
  module: {
    text: '受信任模块 · 宿主权限',
    title: '与宿主同源同 realm 运行，可访问宿主 API 与凭据头。仅适用于本地编写或自行安装的插件。',
  },
  iframe: {
    text: 'iframe 沙箱',
    title: '在 sandbox iframe 中运行：无宿主 DOM/存储访问，不含 allow-top-navigation，无法接管宿主页面。',
  },
  panel: {
    text: '净化片段',
    title: 'HTML 片段经 DOMPurify 净化后内联渲染，脚本与事件属性被移除。',
  },
};

/** 插件舱牌：封装纹 + 封装签 + 舱灯状态 + 独立窗口 / 刷新 */
export function PluginBayHeader({
  item,
  status,
  onReload,
}: {
  item: PluginNavItem;
  status: PluginStatusPayload | null;
  onReload: () => void;
}) {
  const trust = TRUST_LABEL[item.mode];
  return (
    <div className="pl-bay-head flex flex-wrap items-center gap-3 px-4 py-2">
      <span className="pl-seal" data-seal={item.mode} aria-hidden="true" />
      <Badge variant="outline" data-trust={item.mode} title={trust.title} className="pl-trust">
        {trust.text}
      </Badge>
      <div className="pl-lamp-wrap flex min-w-0 flex-1 flex-wrap items-center gap-2 text-sm">
        {item.statusUrl && (
          <>
            <span className="pl-lamp" data-state={status?.connected ? 'on' : 'off'} aria-hidden="true" />
            <Badge variant={status?.connected ? 'secondary' : 'outline'} className="pl-status">
              {status?.text ?? item.pluginName}
            </Badge>
            {status?.detail && (
              <span className="pl-detail truncate text-xs text-muted-foreground" title={status.detail}>
                {status.detail}
              </span>
            )}
          </>
        )}
        {!item.statusUrl && <span className="pl-name">{item.pluginName}</span>}
      </div>
      <div className="pl-actions ml-auto flex items-center gap-1">
        {item.url && (
          <Button
            variant="outline"
            size="sm"
            className="pl-open"
            onClick={() => window.open(item.url, '_blank', 'noopener,noreferrer')}
            title="在独立窗口打开"
          >
            <ExternalLink data-icon="inline-start" />
            独立窗口
          </Button>
        )}
        {item.mode === 'iframe' && (
          <Button variant="ghost" size="icon-sm" className="pl-reload" onClick={onReload} aria-label="刷新插件页面">
            <RefreshCw />
          </Button>
        )}
      </div>
    </div>
  );
}
