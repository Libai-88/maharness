import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Archive, ListChecks, MoreHorizontal, Pin, Plus, Settings, Trash2, X } from 'lucide-react';
import BrandStroke from '@/brand/BrandStroke';
import BrandWordmark from '@/brand/BrandWordmark';
import type { Session } from '../types';
import type { WorkspaceInfo } from '../workspace-types';
import type { SessionSearchHit } from '../session-search-api';
import { AGENT_NAME, APP_VERSION, chatTime, displayTitle, previewOf } from '../voice';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import {
  Sidebar as SidebarRoot,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar';
import SidebarLoadMore from './SidebarLoadMore';
import SessionSearch from './SessionSearch';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { BUILTIN_TABS, type MainTab } from './sidebar-tabs';
function SessionManageBar({
  allSelected,
  selectedCount,
  onToggleAll,
}: {
  allSelected: boolean;
  selectedCount: number;
  onToggleAll: () => void;
}) {
  return (
    <div className="mx-2 mb-1.5 flex items-center justify-between rounded-lg bg-sidebar-accent px-2.5 py-1.5 text-[11px]">
      <span className="flex cursor-pointer items-center gap-2">
        <Checkbox
          aria-label="全选会话"
          checked={allSelected ? true : selectedCount ? 'indeterminate' : false}
          onCheckedChange={() => onToggleAll()}
        />
        全选
      </span>
      <span className="text-muted-foreground">{selectedCount} 已选</span>
    </div>
  );
}
interface Props {
  projectPicker?: React.ReactNode;
  projectId?: string;
  projects?: WorkspaceInfo[];
  sessions: Session[];
  hasMoreSessions?: boolean;
  loadingMoreSessions?: boolean;
  onLoadMoreSessions?: () => void;
  activeId: string | null;
  activeTab: MainTab;
  onTab: (t: MainTab) => void;
  onSelect: (id: string) => void;
  onSelectSearchHit?: (hit: SessionSearchHit) => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
  onArchive: (id: string, archived: boolean) => void;
  onPin: (id: string, pinned: boolean) => void;
  onRename: (id: string, title: string) => void;
  onBatchDelete: (ids: string[]) => void;
  onBatchArchive: (ids: string[]) => void;
  settingsOpen: boolean;
  onToggleSettings: () => void;
  pluginRunning: number;
  streamingId?: string | null;
  version?: string;
}

const READS_KEY = 'maharness-reads';

function loadReads(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(READS_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}
export default memo(function Sidebar({
  projectPicker,
  projectId,
  projects,
  sessions,
  hasMoreSessions,
  loadingMoreSessions,
  onLoadMoreSessions,
  activeId,
  activeTab,
  onTab,
  onSelect,
  onSelectSearchHit,
  onCreate,
  onDelete,
  onArchive,
  onPin,
  onRename,
  onBatchDelete,
  onBatchArchive,
  settingsOpen,
  onToggleSettings,
  pluginRunning,
  streamingId,
  version,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [managing, setManaging] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reads, setReads] = useState<Record<string, number>>(loadReads);
  const [confirm, setConfirm] = useState<{ text: string; okText?: string; danger?: boolean; onOk: () => void } | null>(null);
  const renameCommitted = useRef(false);
  const { setOpenMobile } = useSidebar();
  const markRead = useCallback((id: string | null) => {
    if (!id) return;
    setReads((prev) => {
      const next = { ...prev, [id]: Date.now() };
      try {
        localStorage.setItem(READS_KEY, JSON.stringify(next));
      } catch {
        // localStorage may be unavailable in privacy mode.
      }
      return next;
    });
  }, []);
  useEffect(() => {
    markRead(activeId);
  }, [activeId, markRead]);
  const pinned = sessions.filter((s) => s.pinned && !s.archived);
  const normal = sessions.filter((s) => !s.pinned && !s.archived);
  const archived = sessions.filter((s) => s.archived);
  const allIds = sessions.map((s) => s.id);
  const allSelected = allIds.length > 0 && allIds.every((id) => selected.has(id));
  const commitRename = () => {
    if (renameCommitted.current) return;
    renameCommitted.current = true;
    if (editingId && draft.trim()) onRename(editingId, draft.trim());
    setEditingId(null);
  };
  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(allIds));
  const exitManage = () => {
    setManaging(false);
    setSelected(new Set());
  };
  const doBatchDelete = () => {
    if (!selected.size) return;
    const n = selected.size;
    setConfirm({
      text: `删掉这 ${n} 段对话？删了就找不回来了。`,
      okText: '删除',
      danger: true,
      onOk: () => {
        onBatchDelete([...selected]);
        exitManage();
      },
    });
  };
  const doBatchArchive = () => {
    if (!selected.size) return;
    const n = selected.size;
    setConfirm({
      text: `把这 ${n} 段对话收进归档？之后随时能翻出来。`,
      okText: '归档',
      onOk: () => {
        onBatchArchive([...selected]);
        exitManage();
      },
    });
  };

  const askDelete = (s: Session) =>
    setConfirm({
      text: `删掉「${displayTitle(s.title)}」这段对话？删了就找不回来了。`,
      okText: '删除',
      danger: true,
      onOk: () => onDelete(s.id),
    });

  const renderItem = (s: Session) => {
    const modeText = s.mode === 'plan' ? '计划模式' : s.mode === 'goal' ? '目标模式' : '';
    const preview = previewOf(s.lastRole, s.lastMsg);
    const typing = streamingId === s.id;
    const unread = s.id !== activeId && !managing && s.lastRole === 'assistant' && s.updatedAt > (reads[s.id] ?? 0);
    const active = s.id === activeId;

    if (editingId === s.id) {
      return (
        <SidebarMenuItem key={s.id}>
          <div className="flex min-h-[56px] items-center gap-2 rounded-lg px-3 py-2.5">
            <Input
              className="min-w-0 flex-1"
              aria-label="重命名会话"
              value={draft}
              autoFocus
              onFocus={() => {
                renameCommitted.current = false;
              }}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitRename();
                } else if (event.key === 'Escape') {
                  renameCommitted.current = true;
                  setEditingId(null);
                }
                event.stopPropagation();
              }}
              onBlur={commitRename}
            />
          </div>
        </SidebarMenuItem>
      );
    }

    return (
      <SidebarMenuItem key={s.id}>
        {managing && (
          <Checkbox
            checked={selected.has(s.id)}
            onCheckedChange={() => toggleSelect(s.id)}
            aria-label={`选择会话 ${displayTitle(s.title)}`}
            className="absolute top-4 left-2"
          />
        )}
        <SidebarMenuButton
          isActive={managing ? selected.has(s.id) : active}
          size="lg"
          className={cn(
            'h-auto min-h-[56px] items-start gap-2.5 rounded-lg px-3 py-2.5 pr-9 data-[active=true]:bg-sidebar-accent',
            managing && 'pl-9',
          )}
          onClick={() => {
            if (managing) toggleSelect(s.id);
            else {
              markRead(s.id);
              onSelect(s.id);
              setOpenMobile(false);
            }
          }}
          onDoubleClick={() => {
            if (!managing) {
              setEditingId(s.id);
              setDraft(s.title || '');
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'F2' && !managing) {
              event.preventDefault();
              setEditingId(s.id);
              setDraft(s.title || '');
            }
          }}
          title={s.title || '新会话'}
          aria-current={active ? 'page' : undefined}
        >
          <span className="flex min-w-0 flex-1 flex-col gap-1 text-left">
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[14px] font-medium tracking-[-0.01em]">{displayTitle(s.title)}</span>
              {unread && <span className="size-1.5 shrink-0 rounded-full bg-[var(--brand-secondary)]" role="img" aria-label="未读" />}
              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{chatTime(s.updatedAt)}</span>
            </span>
            <span className="min-h-4 truncate text-[12px] leading-5 text-muted-foreground">
              {typing ? (
                <span className="text-sidebar-foreground">{AGENT_NAME}正在输入…</span>
              ) : preview ? (
                <span>{preview}</span>
              ) : s.role ? (
                <span>{s.role} 接手了</span>
              ) : modeText ? (
                <span>{modeText}</span>
              ) : (
                <span>还没聊过，打个招呼吧</span>
              )}
            </span>
          </span>
        </SidebarMenuButton>

        {!managing && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuAction showOnHover aria-label={`管理会话 ${displayTitle(s.title)}`}>
                <MoreHorizontal />
              </SidebarMenuAction>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-36">
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => onPin(s.id, !s.pinned)}>
                  <Pin />
                  {s.pinned ? '取消置顶' : '置顶'}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onArchive(s.id, !s.archived)}>
                  <Archive />
                  {s.archived ? '移出归档' : '归档'}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => askDelete(s)}>
                  <Trash2 />
                  删除
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </SidebarMenuItem>
    );
  };

  return (
    <SidebarRoot collapsible="offcanvas" className="sidebar-surface border-r border-sidebar-border">
      <SidebarHeader className="h-14 flex-row items-center gap-2.5 px-4">
        <BrandStroke size={28} />
        <div className="min-w-0">
          <div className="truncate">
            <BrandWordmark className="text-[27px]" />
          </div>
          <div className="mt-1 text-[9px] leading-none tracking-[0.16em] text-muted-foreground uppercase">Agent workspace</div>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>工作区</SidebarGroupLabel>
          <SidebarMenu>
            {BUILTIN_TABS.map((tab) => (
              <SidebarMenuItem key={tab.key}>
                <SidebarMenuButton
                  isActive={activeTab === tab.key && !settingsOpen}
                  tooltip={tab.label}
                  onClick={() => {
                    onTab(tab.key);
                    setOpenMobile(false);
                  }}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>对话</SidebarGroupLabel>
          <SessionSearch
            projectId={projectId}
            projects={projects}
            onSelect={(hit) => (onSelectSearchHit ?? ((item) => onSelect(item.sessionId)))(hit)}
          />
          {projectPicker}
          <div className="flex gap-2 px-3 pb-2">
            <Button
              variant="secondary"
              className="h-9 flex-1 justify-start rounded-lg bg-sidebar-accent px-3.5 text-sm text-sidebar-accent-foreground shadow-none hover:bg-sidebar-accent/80"
              disabled={managing}
              onClick={() => {
                onCreate();
                setOpenMobile(false);
              }}
            >
              <Plus data-icon="inline-start" />
              新会话
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-9 rounded-lg bg-transparent"
              onClick={() => {
                if (managing) exitManage();
                else setManaging(true);
              }}
              title={managing ? '退出批量管理' : '批量管理会话'}
              aria-label={managing ? '退出批量管理' : '批量管理会话'}
            >
              {managing ? <X /> : <ListChecks />}
            </Button>
          </div>

          {managing && <SessionManageBar allSelected={allSelected} selectedCount={selected.size} onToggleAll={toggleAll} />}

          {sessions.length === 0 && (
            <Empty className="px-3 py-8">
              <EmptyHeader>
                <EmptyTitle>还没有对话</EmptyTitle>
                <EmptyDescription>点击「新会话」开始。</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </SidebarGroup>

        {pinned.length > 0 && (
          <SidebarGroup className="py-0">
            <SidebarGroupLabel>置顶</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>{pinned.map(renderItem)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {normal.length > 0 && (
          <SidebarGroup className="py-0">
            <SidebarGroupLabel>最近</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>{normal.map(renderItem)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {archived.length > 0 && (
          <SidebarGroup className="py-0">
            <SidebarGroupLabel>归档</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>{archived.map(renderItem)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {hasMoreSessions && <SidebarLoadMore loading={loadingMoreSessions} onLoad={onLoadMoreSessions} />}
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border p-3">
        {managing ? (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="flex-1" onClick={doBatchArchive} disabled={!selected.size}>
              <Archive data-icon="inline-start" />
              归档
            </Button>
            <Button variant="destructive" size="sm" className="flex-1" onClick={doBatchDelete} disabled={!selected.size}>
              <Trash2 data-icon="inline-start" />
              删除
            </Button>
            <Button size="sm" onClick={exitManage}>
              完成
            </Button>
          </div>
        ) : (
          <>
            <div className="mb-2.5 flex items-center justify-between px-1 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-[var(--brand-secondary)]" />
                {pluginRunning} 个插件运行中
              </span>
              <span className="font-mono">v{version ?? APP_VERSION}</span>
            </div>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={settingsOpen}
                  onClick={() => {
                    onToggleSettings();
                    setOpenMobile(false);
                  }}
                >
                  <Settings />
                  设置
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </>
        )}
      </SidebarFooter>
      <AlertDialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>请确认</AlertDialogTitle>
            <AlertDialogDescription className="leading-6">{confirm?.text}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>再想想</AlertDialogCancel>
            <AlertDialogAction
              variant={confirm?.danger ? 'destructive' : 'default'}
              onClick={() => {
                confirm?.onOk();
                setConfirm(null);
              }}
            >
              {confirm?.okText ?? '好'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <SidebarRail />
    </SidebarRoot>
  );
});
