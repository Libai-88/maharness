/**
 * ui/src/components/SessionBranchMenu.tsx —— 当前会话的更多操作：创建分支、导出 Markdown / JSON。
 *
 * 分叉成功后广播 maharness:session-forked 事件，由 use-session-actions 统一刷新侧栏并切换过去。
 */
import { Download, GitBranch, MoreHorizontal } from 'lucide-react';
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function useSessionBranchActions(sessionId: string) {
  const [busy, setBusy] = useState<'fork' | SessionExportFormat | null>(null);

  const fork = async () => {
    if (busy) return;
    setBusy('fork');
    try {
      const result = await sessionBranchApi.fork(sessionId);
      window.dispatchEvent(new CustomEvent('maharness:session-forked', { detail: { session: result.session } }));
      toast.success(`已创建分支会话（${result.messageCount} 条消息）`);
    } catch (error) {
      toast.error(`创建分支失败：${errorText(error)}`);
    } finally {
      setBusy(null);
    }
  };

  const download = async (format: SessionExportFormat) => {
    if (busy) return;
    setBusy(format);
    try {
      await sessionBranchApi.download(sessionId, format);
      toast.success(format === 'json' ? '已导出会话 JSON' : '已导出会话 Markdown');
    } catch (error) {
      toast.error(`导出失败：${errorText(error)}`);
    } finally {
      setBusy(null);
    }
  };

  return { busy, fork, download };
}

export default function SessionBranchMenu({ session }: { session: Session }) {
  const { busy, fork, download } = useSessionBranchActions(session.id);
  return (
    <DropdownMenu>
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
      <DropdownMenuContent align="start" className="w-44">
        <DropdownMenuLabel>当前会话</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => void fork()} disabled={busy !== null} data-testid="session-fork-action">
          <GitBranch />
          创建分支会话
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => void download('markdown')} disabled={busy !== null}>
            <Download />
            导出 Markdown
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void download('json')} disabled={busy !== null}>
            <Download />
            导出 JSON
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
