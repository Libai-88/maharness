import { materialApi, type Material, type MaterialRef } from '../material-api';
import { toast } from 'sonner';
import RunFiles from './RunFiles';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { RunInfo } from '../run-api';
import RunControls from './RunControls';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type {
  ApprovalItem,
  ChatMessage,
  PluginDiagnostic,
  PluginInfo,
  PluginNavItem,
  ProviderInfo,
  Session,
  TodoCard,
  TraceStep,
} from '../types';
import type { Brand, Theme } from '../app-shell';
import type { MainTab } from './Sidebar';
import { AGENT_NAME, APP_VERSION, sys } from '../voice';
import { Toaster } from '@/components/ui/sonner';
import { MessageCircle, PanelRight, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import Sidebar from './Sidebar';
import ChatView from './ChatView';
import TracePanel from './TracePanel';
import PluginTabView from './PluginTabView';

const TAB_TITLES: Record<string, string> = {
  runs: '运行记录',
  files: '文件工作区',
  workbench: '工作台',
  automations: '自动化',
  plugins: '插件管理',
  stats: '缓存与成本',
};

const MaterialViewer = lazy(() => import('./MaterialViewer'));
const RunsView = lazy(() => import('./RunsView'));
const FilesView = lazy(() => import('./FilesView'));
const WorkbenchView = lazy(() => import('./WorkbenchView'));
const AutomationsView = lazy(() => import('./AutomationsView'));
const PluginsView = lazy(() => import('./PluginsView'));
const StatsView = lazy(() => import('./StatsView'));
const SettingsView = lazy(() => import('./SettingsView'));

interface Props {
  projectPicker?: React.ReactNode;
  projectName?: string;
  skillsWorkspaceId?: string;
  skillsWorkspaceName?: string;
  onSelectProject: (id: string) => void;
  currentRun: RunInfo | null;
  onFrameworkTask: (id: string, message: string) => void;
  onNewTask: (message: string) => Promise<void>;
  onRunChanged: () => void;
  sessions: Session[];
  activeId: string | null;
  messages: ChatMessage[];
  streaming: boolean;
  models: { id: string; label: string; model: string; provider: string }[];
  sel: { provider: string; model: string } | null;
  plugins: PluginInfo[];
  pluginDiagnostics: PluginDiagnostic[];
  providers: ProviderInfo[];
  activeTab: MainTab;
  settingsOpen: boolean;
  traceSteps: TraceStep[];
  traceStats: { trace: Record<string, number>; cache: Record<string, number>; l1Enabled: boolean } | null;
  traceOpen: boolean;
  plan: import('../types').PlanState | null;
  todos: TodoCard[];
  theme: Theme;
  brand: Brand;
  budgetHit: { cost: number; budget: number } | null;
  sessionCost: number;
  streamStatus: string | null;
  liveState: 'open' | 'down';
  squad: Record<string, { total: number; done: number; failed: number; running: Record<string, string> }>;
  approvals: ApprovalItem[];
  providerAuthFailed: { label: string; lastError: string } | null;
  currentSession?: Session;
  groupMembers: unknown[];
  activity: string | null;
  modeLabel: string;
  modelLabel: string;
  modelTag: string;
  pluginRunning: number;
  pluginNav: PluginNavItem[];
  modeItems: { key: string; label: string; dot?: string; sub?: string }[];
  workbenchTabKey?: string;
  activePluginNav: PluginNavItem | null;
  pendingInference: { objective: string; rationale: string; confidence: number } | null;
  onTab: (tab: MainTab) => void;
  onSelectSession: (id: string) => void;
  onCreateSession: () => void;
  onDeleteSession: (id: string) => void;
  onArchiveSession: (id: string, archived: boolean) => void;
  onPinSession: (id: string, pinned: boolean) => void;
  onRenameSession: (id: string, title: string) => void;
  onBatchDelete: (ids: string[]) => void;
  onBatchArchive: (ids: string[]) => void;
  onToggleSettings: () => void;
  onSetSessionMode: (mode: string) => void;
  onSelectModel: (id: string) => void;
  onSend: (text: string, materials?: MaterialRef[]) => void;
  onStop: () => void;
  onResume: () => Promise<void>;
  onApproval: (id: string, approved: boolean) => void;
  onConfirmInference: (objective: string, acceptance: string) => void;
  onRoleReset: () => void;
  onRefreshTrace: () => void;
  onRefreshProviders: () => void;
  onPluginAction: (id: string, action: 'enable' | 'disable' | 'reload' | 'uninstall') => Promise<void> | void;
  onSystemMessage: (content: string) => void;
  onRemoveMessage: (id: string) => void;
  onTraceOpenChange: (open: boolean) => void;
  onThemeChange: (theme: Theme) => void;
  onBrandChange: (brand: Brand) => void;
  onActiveTabChange: (tab: MainTab) => void;
  onSettingsOpenChange: (open: boolean) => void;
}

export default function AppView(props: Props) {
  const {
    sessions,
    activeId,
    messages,
    streaming,
    models,
    sel,
    plugins,
    pluginDiagnostics,
    providers,
    activeTab,
    settingsOpen,
    traceSteps,
    traceStats,
    traceOpen,
    plan,
    todos,
    theme,
    brand,
    budgetHit,
    sessionCost,
    streamStatus,
    liveState,
    squad,
    approvals,
    providerAuthFailed,
    currentSession,
    groupMembers,
    activity,
    modeLabel,
    modelLabel,
    modelTag,
    pluginRunning,
    pluginNav,
    modeItems,
    workbenchTabKey,
    activePluginNav,
    pendingInference,
  } = props;

  const [pendingFile, setPendingFile] = useState<{ material: Material; quote?: string }>();
  const [viewing, setViewing] = useState<{ material: Material; block?: string; page?: number }>();
  const handleUseMaterial = (material: Material, quote?: string) => {
    if (!activeId || (currentSession?.workspace && currentSession.workspace !== material.workspace)) {
      toast.error('请打开此文件所属项目的会话后再添加附件');
      return;
    }
    setPendingFile({ material, quote });
    setViewing(undefined);
    props.onActiveTabChange('chat');
  };
  useEffect(() => {
    const openSource = () => {
      const query = new URLSearchParams(location.hash.slice(1));
      const id = query.get('material');
      if (!id) return;
      void materialApi
        .get(id)
        .then((material) => {
          if (query.get('version') !== material.version) throw new Error('来源版本不匹配，请重新选择文件');
          setViewing({ material, block: query.get('block') ?? undefined, page: Number(query.get('page')) || undefined });
        })
        .catch((error) => toast.error(String(error)));
    };
    window.addEventListener('hashchange', openSource);
    openSource();
    return () => window.removeEventListener('hashchange', openSource);
  }, []);
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 1100px)').matches);
  const traceToggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1100px)');
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (activeTab !== 'chat' || settingsOpen) props.onTraceOpenChange(false);
  }, [activeTab, settingsOpen, props.onTraceOpenChange]);

  const viewFallback = (
    <div className="flex min-h-32 flex-1 items-center justify-center gap-2 p-6 text-sm text-muted-foreground" aria-busy="true">
      <Spinner />
      <span>加载中…</span>
    </div>
  );
  const tabTitle = settingsOpen ? '设置' : (activePluginNav?.pluginName ?? TAB_TITLES[activeTab] ?? '缓存与成本');

  return (
    <TooltipProvider>
      <SidebarProvider
        defaultOpen
        className="h-[100dvh] w-full min-h-0"
        style={{ '--sidebar-width': '264px', '--sidebar-width-icon': '48px' } as React.CSSProperties}
      >
        <Sidebar
          projectPicker={props.projectPicker}
          sessions={sessions}
          activeId={activeId}
          activeTab={activeTab}
          onTab={props.onTab}
          onSelect={props.onSelectSession}
          onCreate={props.onCreateSession}
          onDelete={props.onDeleteSession}
          onArchive={props.onArchiveSession}
          onPin={props.onPinSession}
          onRename={props.onRenameSession}
          onBatchDelete={props.onBatchDelete}
          onBatchArchive={props.onBatchArchive}
          settingsOpen={settingsOpen}
          onToggleSettings={props.onToggleSettings}
          pluginRunning={pluginRunning}
          streamingId={streaming ? activeId : null}
          version={APP_VERSION}
        />

        <SidebarInset className="workspace-canvas min-h-0 overflow-hidden min-w-0">
          <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-background/65 px-5 backdrop-blur-xl">
            <div className="flex min-w-0 items-center gap-3">
              <SidebarTrigger className="size-8 shrink-0" />
              {activeTab === 'chat' && !settingsOpen ? (
                <div className="min-w-0">
                  <div className="truncate text-[15px] leading-tight font-medium tracking-[-0.01em]">
                    {currentSession?.title ?? '新会话'}
                  </div>
                  {currentSession?.workspace && <div className="truncate text-xs text-muted-foreground" title={currentSession.workspace}>{props.projectName ?? currentSession.workspace}</div>}
                  <div className="mt-1 flex items-center gap-1.5 text-[12px] leading-4 text-muted-foreground">
                    <span
                      className={cn('size-1.5 rounded-full', liveState === 'down' ? 'bg-destructive' : 'bg-[var(--brand-secondary)]')}
                    />
                    <span className="truncate" data-testid="connection-status" data-state={liveState}>
                      {liveState === 'down'
                        ? sys.offline
                        : streaming
                          ? (activity ?? streamStatus ?? sys.started)
                          : groupMembers.length
                            ? `${groupMembers.length} 位帮手协作中`
                            : `${AGENT_NAME} · 在线`}
                    </span>
                  </div>
                </div>
              ) : (
                <span className="truncate text-[15px] font-medium tracking-[-0.01em]">{tabTitle}</span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {settingsOpen ? (
                <Button variant="ghost" size="icon-sm" onClick={() => props.onTab('chat')} title="关闭设置" aria-label="关闭设置">
                  <X />
                </Button>
              ) : activeTab === 'chat' ? (
                <>
                  <Select value={currentSession?.mode ?? 'normal'} onValueChange={(key) => void props.onSetSessionMode(key)}>
                    <SelectTrigger
                      size="sm"
                      className="h-8 max-w-[220px] border-transparent bg-transparent shadow-none hover:bg-secondary"
                      aria-label="会话模式"
                      title={modeLabel}
                    >
                      <MessageCircle className="md:hidden" />
                      <SelectValue>{modeLabel}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {modeItems.map((item) => (
                          <SelectItem key={item.key} value={item.key}>
                            {item.label}
                            {item.sub && <span className="ml-auto font-mono text-[11px] text-muted-foreground">{item.sub}</span>}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <Button
                    ref={traceToggleRef}
                    variant={traceOpen ? 'secondary' : 'ghost'}
                    size="icon-sm"
                    onClick={() => props.onTraceOpenChange(!traceOpen)}
                    title="运行轨迹面板"
                    aria-label="运行轨迹面板"
                    aria-expanded={traceOpen}
                    aria-controls={traceOpen ? 'chat-trace-panel' : undefined}
                  >
                    {traceOpen ? <X /> : <PanelRight />}
                  </Button>
                </>
              ) : (
                <>
                  <span
                    className="hidden items-center gap-1.5 text-[12px] text-muted-foreground sm:inline-flex"
                    title={liveState === 'down' ? sys.offline : '与后端的实时事件通道正常'}
                  >
                    <span
                      className={cn('size-1.5 rounded-full', liveState === 'down' ? 'bg-destructive' : 'bg-[var(--brand-secondary)]')}
                    />
                    {liveState === 'down' ? '重连中' : '实时'}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => props.onTab('chat')}
                    title="关闭页面，返回会话"
                    aria-label="关闭页面，返回会话"
                  >
                    <X />
                  </Button>
                </>
              )}
            </div>
          </header>

          <Suspense fallback={viewFallback}>
            <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden" key={settingsOpen ? 'settings' : activeTab}>
              {settingsOpen ? (
                <SettingsView
                  skillsWorkspaceId={props.skillsWorkspaceId}
                  skillsWorkspaceName={props.skillsWorkspaceName}
                  onStartTask={() => {
                    props.onSettingsOpenChange(false);
                    props.onActiveTabChange('chat');
                  }}
                  providers={providers}
                  onChanged={props.onRefreshProviders}
                  theme={theme}
                  onThemeChange={props.onThemeChange}
                  brand={brand}
                  onBrandChange={props.onBrandChange}
                  onOpenPlugins={() => props.onTab('plugins')}
                  onOpenRuns={() => props.onTab('runs')}
                  onOpenStats={() => props.onTab('stats')}
                  pluginNav={pluginNav}
                  onOpenPluginNav={props.onTab}
                />
              ) : activeTab === 'chat' ? (
                <div className="flex min-h-0 flex-1">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <ChatView
                      initialMaterial={pendingFile}
                      onMaterialAttached={() => setPendingFile(undefined)}
                      runControls={
                        <>
                          {props.currentRun && (
                            <RunControls
                              key={props.currentRun.id}
                              run={props.currentRun}
                              onChanged={props.onRunChanged}
                              onResume={props.onResume}
                              onNew={props.onNewTask}
                            />
                          )}
                          <RunFiles
                            sessionId={activeId ?? undefined}
                            revision={props.currentRun?.updatedAt}
                            onOpen={(material) => setViewing({ material })}
                            onUse={handleUseMaterial}
                          />
                          {props.currentRun?.materials?.length ? (
                            <div className="flex flex-wrap gap-2 px-4 py-2">
                              {props.currentRun.materials.map((material) => (
                                <Button key={material.id} variant="ghost" size="sm" onClick={() => setViewing({ material })}>
                                  {material.name}
                                </Button>
                              ))}
                            </div>
                          ) : null}
                        </>
                      }
                      messages={messages}
                      streaming={streaming}
                      onSend={props.onSend}
                      pendingInference={pendingInference}
                      onConfirmInference={props.onConfirmInference}
                      onStop={props.onStop}
                      hasModels={models.length > 0}
                      approvals={approvals.filter((approval) => !approval.sessionId || approval.sessionId === activeId)}
                      onApproval={props.onApproval}
                      plan={plan}
                      todos={todos.filter((todo) => !todo.sessionId || todo.sessionId === currentSession?.id)}
                      modelLabel={modelLabel}
                      modelTag={modelTag}
                      models={models}
                      onSelectModel={(key) => void props.onSelectModel(key)}
                      selectedModelId={sel ? `${sel.provider}@${sel.model}` : undefined}
                      streamStatus={streamStatus}
                      squad={squad[activeId ?? '']}
                      role={currentSession?.role}
                      onRoleReset={props.onRoleReset}
                      budgetHit={budgetHit}
                      sessionCost={sessionCost}
                      onSystemMsg={props.onSystemMessage}
                      sessionKey={activeId ?? undefined}
                      onRemoveMessage={props.onRemoveMessage}
                      providerAuthFailed={providerAuthFailed}
                      onOpenSettings={() => {
                        props.onActiveTabChange('chat');
                        props.onSettingsOpenChange(true);
                      }}
                    />
                  </div>
                  {!narrow && traceOpen && (
                    <aside
                      id="chat-trace-panel"
                      data-testid="trace-panel"
                      aria-label="运行轨迹"
                      className="flex w-80 shrink-0 flex-col border-l bg-card xl:w-[22rem]"
                    >
                      <TracePanel run={props.currentRun} steps={traceSteps} stats={traceStats} onRefresh={props.onRefreshTrace} />
                    </aside>
                  )}
                  {narrow && (
                    <Sheet open={traceOpen} onOpenChange={props.onTraceOpenChange}>
                      <SheetContent
                        id="chat-trace-panel"
                        className="w-[min(92vw,24rem)] gap-0"
                        onCloseAutoFocus={(event) => {
                          event.preventDefault();
                          traceToggleRef.current?.focus();
                        }}
                      >
                        <SheetHeader className="pr-12">
                          <SheetTitle>运行轨迹</SheetTitle>
                          <SheetDescription>模型调用、工具执行与缓存使用。</SheetDescription>
                        </SheetHeader>
                        <div data-testid="trace-panel" className="flex min-h-0 flex-1 flex-col">
                          <TracePanel run={props.currentRun} steps={traceSteps} stats={traceStats} onRefresh={props.onRefreshTrace} />
                        </div>
                      </SheetContent>
                    </Sheet>
                  )}
                </div>
              ) : activeTab === 'runs' ? (
                <RunsView onSession={(id) => props.onSelectSession(id)} />
              ) : activeTab === 'files' ? (
                <FilesView
                  sessionId={activeId ?? undefined}
                  sessionWorkspace={currentSession?.workspace}
                  onSelectProject={props.onSelectProject}
                  onFrameworkTask={props.onFrameworkTask}
                  onUseMaterial={handleUseMaterial}
                />
              ) : activeTab === 'workbench' ? (
                <WorkbenchView
                  onSession={props.onSelectSession}
                  onAutomations={() => props.onTab('automations')}
                  onOpenWorkbench={workbenchTabKey ? () => props.onTab(workbenchTabKey) : undefined}
                />
              ) : activeTab === 'automations' ? (
                <AutomationsView onSession={props.onSelectSession} />
              ) : activeTab === 'plugins' ? (
                <PluginsView plugins={plugins} diagnostics={pluginDiagnostics} onAction={props.onPluginAction} />
              ) : activePluginNav ? (
                <PluginTabView key={activePluginNav.key} item={activePluginNav} onSelectSession={props.onSelectSession} />
              ) : (
                <StatsView />
              )}
            </div>
          </Suspense>
        </SidebarInset>

        <Dialog
          open={Boolean(viewing)}
          onOpenChange={(open) => {
            if (!open) {
              setViewing(undefined);
              history.replaceState(null, '', location.pathname + location.search);
            }
          }}
        >
          <DialogContent className="flex h-[90dvh] max-w-5xl flex-col sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>{viewing?.material.name ?? '文件预览'}</DialogTitle>
            </DialogHeader>
            {viewing && (
              <Suspense fallback={<Spinner />}>
                <MaterialViewer material={viewing.material} focusBlock={viewing.block} page={viewing.page} onUse={handleUseMaterial} />
              </Suspense>
            )}
          </DialogContent>
        </Dialog>
        <Toaster theme={theme} position="bottom-right" gap={8} visibleToasts={4} />
      </SidebarProvider>
    </TooltipProvider>
  );
}
