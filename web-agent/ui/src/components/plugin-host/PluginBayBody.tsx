import type { RefObject } from 'react';
import DOMPurify from 'dompurify';
import { ShieldAlert } from 'lucide-react';
import type { PluginNavItem } from '../../types';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import PluginModuleView from '../PluginModuleView';

interface PluginBayBodyProps {
  item: PluginNavItem;
  panel: { title: string; html: string } | null;
  panelError: string | null;
  reloadKey: number;
  frame: RefObject<HTMLIFrameElement | null>;
}

/** 插件舱舱框：宿主模块 / sandbox iframe / 净化读样纸 / 故障便条与空舱位 */
export function PluginBayBody({ item, panel, panelError, reloadKey, frame }: PluginBayBodyProps) {
  if (item.mode === 'module') return <PluginModuleView item={item} />;
  if (item.mode === 'iframe') {
    const src = `${item.url}${item.url.includes('?') ? '&' : '?'}_t=${reloadKey}`;
    return (
      <div className="pl-frame" key={reloadKey} data-reloading={reloadKey > 0 ? '1' : undefined}>
        <span className="pl-reload-bar" aria-hidden="true" />
        <iframe
          ref={frame}
          key={reloadKey}
          src={src}
          title={item.label}
          className="min-h-0 w-full flex-1 border-0"
          sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-downloads"
        />
      </div>
    );
  }
  if (panelError) {
    return (
      <Alert variant="destructive" className="pl-fault m-4 w-auto">
        <ShieldAlert />
        <AlertTitle>插件面板加载失败</AlertTitle>
        <AlertDescription>{panelError}</AlertDescription>
      </Alert>
    );
  }
  if (!panel) {
    return (
      <div className="pl-busy flex min-h-32 flex-1 items-center justify-center gap-2 p-6 text-sm text-muted-foreground" aria-busy="true">
        <Spinner />
        <span>加载插件页面…</span>
      </div>
    );
  }
  return (
    <ScrollArea className="pl-panel-scroll min-h-0 flex-1">
      <div className="pl-panel-wrap mx-auto flex w-full max-w-[1200px] flex-col gap-7 p-5 md:p-8">
        <article className="pl-sheet">
          <div className="pl-sheet-title">{panel.title}</div>
          {/* biome-ignore lint/security/noDangerouslySetInnerHtml: 面板 HTML 先经 DOMPurify 消毒 */}
          <div className="pl-sheet-body min-w-0 wrap-break-word" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(panel.html) }} />
        </article>
      </div>
    </ScrollArea>
  );
}
