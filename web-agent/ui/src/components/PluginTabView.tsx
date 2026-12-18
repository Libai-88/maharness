// ui/src/components/PluginTabView.tsx —— 插件贡献的顶层标签页（通用容器）
//
// 第一性原理：前端不应该知道任何插件的存在。插件在 plugin.json 声明 nav，
// 前端遍历声明生成导航；页面内容由插件自己提供（完整 HTML 或 HTML 片段）。
// 本组件是这条通道的**唯一**渲染实现——新增插件页面无需改动前端一行代码。
//
// 两种形态：
//  - iframe：插件提供完整页面（脚本/交互保真，看板、工作台这类应用）；
//  - panel ：插件返回 { title, html } 片段，净化后内联渲染（展示/轻交互）。
//
// 可选页头状态：nav.status 指向一个返回 { text, detail?, connected? } 的端点，
// 本组件通用轮询并展示——插件不需要为了"在页头显示状态"而让前端为它写组件。
import { useEffect, useRef, useState } from 'react';
import type { PluginNavItem } from '../types';
import { navApi } from '../api';
import PluginPageBoundary from './plugin-host/PluginPageBoundary';
import { PluginBayBody } from './plugin-host/PluginBayBody';
import { PluginBayHeader } from './plugin-host/PluginBayHeader';
import { usePluginStatus } from './plugin-host/usePluginStatus';
import './plugin-host/plugin-theme.css';

interface Props {
  item: PluginNavItem;
  onSelectSession?: (id: string) => void;
}

export default function PluginTabView({ item, onSelectSession }: Props) {
  return (
    <PluginPageBoundary pluginId={item.pluginId}>
      <PluginTabBody item={item} onSelectSession={onSelectSession} />
    </PluginPageBoundary>
  );
}

function PluginTabBody({ item, onSelectSession }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const navigate = (event: MessageEvent) => {
      if (
        event.origin === location.origin &&
        event.source === frame.current?.contentWindow &&
        event.data?.type === 'maharness:open-session' &&
        typeof event.data.sessionId === 'string'
      )
        onSelectSession?.(event.data.sessionId);
    };
    window.addEventListener('message', navigate);
    return () => window.removeEventListener('message', navigate);
  }, [onSelectSession]);
  const status = usePluginStatus(item.statusUrl, item.statusIntervalMs);
  const [panel, setPanel] = useState<{ title: string; html: string } | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // ---- panel 模式：取回 HTML 片段（iframe 模式无需请求，浏览器自己加载） ----
  useEffect(() => {
    if (item.mode !== 'panel') return;
    let alive = true;
    setPanel(null);
    setPanelError(null);
    navApi
      .panel(item.url)
      .then((p) => {
        if (alive) setPanel(p);
      })
      .catch((err: unknown) => {
        if (alive) setPanelError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [item.mode, item.url, reloadKey]);

  return (
    <div className="pl-bay flex min-h-0 min-w-0 flex-1 flex-col" data-plugin-id={item.pluginId} data-plugin-mode={item.mode}>
      <PluginBayHeader item={item} status={status} onReload={() => setReloadKey((k) => k + 1)} />
      <PluginBayBody item={item} panel={panel} panelError={panelError} reloadKey={reloadKey} frame={frame} />
    </div>
  );
}
