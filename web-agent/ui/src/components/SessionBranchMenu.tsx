/**
 * ui/src/components/SessionBranchMenu.tsx —— 会话分支、谱系树与 Markdown / JSON / 含图 ZIP / PNG 长图导出。
 *
 * 分叉或切换分支后广播 maharness:session-forked 事件，由 use-session-actions 统一刷新侧栏并切换过去。
 */
import { Download, GitBranch, Image, MoreHorizontal, Network } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { sessionBranchApi, type SessionExportFormat } from '../session-branch-api';
import type { Session } from '../types';
import { exportSessionShareImages } from '../utils/session-image-export';
import SessionLineageDialog from './SessionLineageDialog';

type BusyKind = 'fork' | 'png' | SessionExportFormat;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function exportDoneMessage(format: SessionExportFormat): string {
  if (format === 'zip') return '已导出含图 ZIP 归档（含 session.md / session.json / images/）';
  return format === 'json' ? '已导出会话 JSON' : '已导出会话 Markdown';
}

function useSessionBranchActions(session: Session) {
  const [busy, setBusy] = useState<BusyKind | null>(null);

  const fork = async () => {
    if (busy) return;
    setBusy('fork');
    try {
      const result = await sessionBranchApi.fork(session.id);
      // 先解除 busy 再广播切换会话：否则新会话标题已渲染但菜单项仍 aria-disabled，紧接点击导出会被 Radix 忽略。
      setBusy(null);
      window.dispatchEvent(new CustomEvent('maharness:session-forked', { detail: { session: result.session } }));
      toast.success(`已创建分支会话（${result.messageCount} 条消息）`);
    } catch (error) {
      toast.error(`创建分支失败：${errorText(error)}`);
      setBusy(null);
    }
  };

  const download = async (format: SessionExportFormat) => {
    if (busy) return;
    setBusy(format);
    try {
      await sessionBranchApi.download(session.id, format);
      toast.success(exportDoneMessage(format));
    } catch (error) {
      toast.error(`导出失败：${errorText(error)}`);
    } finally {
      setBusy(null);
    }
  };

  const downloadPng = async () => {
    if (busy) return;
    setBusy('png');
    try {
      const raw = await sessionBranchApi.listMessages(session.id);
      const list = Array.isArray(raw) ? raw : (raw.messages ?? []);
      const pages = await exportSessionShareImages(session, list);
      toast.success(`已导出 ${pages} 张 PNG 分享图`);
    } catch (error) {
      toast.error(`导出分享图片失败：${errorText(error)}`);
    } finally {
      setBusy(null);
    }
  };

  return { busy, fork, download, downloadPng };
}

interface ExportItemsProps {
  busy: BusyKind | null;
  runAndClose: (action: () => Promise<void>) => void;
  download: (format: SessionExportFormat) => Promise<void>;
  downloadPng: () => Promise<void>;
}

function SessionExportItems({ busy, runAndClose, download, downloadPng }: ExportItemsProps) {
  const items: Array<{ format?: SessionExportFormat; png?: boolean; id: string; label: string }> = [
    { format: 'markdown', id: 'export-md-action', label: '导出 Markdown' },
    { format: 'json', id: 'export-json-action', label: '导出 JSON' },
    { format: 'zip', id: 'export-zip-action', label: '导出含图 ZIP' },
    { png: true, id: 'export-png-action', label: '导出分享图片 (PNG)' },
  ];
  return (
    <DropdownMenuGroup>
      {items.map((item) => (
        <DropdownMenuItem
          key={item.id}
          onSelect={() => runAndClose(item.png ? downloadPng : () => download(item.format ?? 'markdown'))}
          disabled={busy !== null}
          data-testid={item.id}
        >
          {item.png ? <Image /> : <Download />}
          {item.label}
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  );
}

export default function SessionBranchMenu({ session }: { session: Session }) {
  const { busy, fork, download, downloadPng } = useSessionBranchActions(session);
  const [lineageOpen, setLineageOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const runAndClose = (action: () => Promise<void>) => {
    setMenuOpen(false);
    void action();
  };
  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-6 shrink-0 text-muted-foreground"
            aria-label="会话操作"
            title="会话操作"
            disabled={busy !== null}
            data-testid="session-actions-menu"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48 duration-0 data-closed:animate-none">
          <DropdownMenuLabel>当前会话</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => runAndClose(fork)} disabled={busy !== null} data-testid="session-fork-action">
            <GitBranch />
            创建分支会话
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setLineageOpen(true)} data-testid="session-lineage-action">
            <Network />
            分支谱系与版本
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <SessionExportItems busy={busy} runAndClose={runAndClose} download={download} downloadPng={downloadPng} />
        </DropdownMenuContent>
      </DropdownMenu>
      <SessionLineageDialog session={session} open={lineageOpen} onOpenChange={setLineageOpen} />
    </>
  );
}
