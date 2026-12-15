import { useSyncExternalStore, type CSSProperties } from 'react';
import { BriefcaseBusiness, CircleHelp, Database, Moon, Search, Sun, Undo2 } from 'lucide-react';
import type { WorkbenchState } from '../../../../plugins/workbench/model';
import { english, L, navigation, store } from './workbench-runtime';
import type { Clock } from './use-workbench-clock';
import type { WorkbenchUi } from './use-workbench-ui';
import type { Preferences } from './Tasks';
import Tasks from './Tasks';
import { Focus, Notes, Projects } from './Views';
import { Backups, Review } from './Reports';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';

function NavFooter({ navigate }: { navigate: (view: string) => void }) {
  const { setOpenMobile } = useSidebar();
  const { connection } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <SidebarFooter>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            onClick={() => {
              navigate('backup');
              setOpenMobile(false);
            }}
            tooltip={connection.name || L('浏览器存储', 'Browser storage')}
          >
            <Database />
            <span>{connection.active ? connection.name : L('存储未连接', 'Storage disconnected')}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarFooter>
  );
}

function Navigation({ view, navigate, search }: { view: string; navigate: (view: string) => void; search: () => void }) {
  const { setOpenMobile } = useSidebar();
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" onClick={() => navigate('focus')} tooltip={L('办公工作台', 'Workbench')}>
              <BriefcaseBusiness />
              <span className="font-medium">{L('办公工作台', 'Workbench')}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton onClick={search} tooltip={L('搜索', 'Search')}>
              <Search />
              <span>{L('搜索', 'Search')}</span>
              <Kbd className="ml-auto">⌘ K</Kbd>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {navigation.map((item) => (
                <SidebarMenuItem key={item.id}>
                  <SidebarMenuButton
                    isActive={view === item.id}
                    onClick={() => {
                      navigate(item.id);
                      setOpenMobile(false);
                    }}
                    tooltip={item.title}
                  >
                    <item.icon />
                    <span>{item.title}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <NavFooter navigate={navigate} />
      <SidebarRail />
    </Sidebar>
  );
}

function Header({
  title,
  clock,
  time,
  onPomo,
  onHelp,
}: {
  title: string;
  clock: Clock | null;
  time: string;
  onPomo: () => void;
  onHelp: () => void;
}) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border/70 bg-background/65 px-5 backdrop-blur-xl">
      <SidebarTrigger aria-label={L('切换导航', 'Toggle navigation')} />
      <h1 className="min-w-0 flex-1 truncate text-[15px] font-medium">{title}</h1>
      <Button variant="ghost" size="sm" onClick={onPomo}>
        {clock ? time : L('专注', 'Focus')}
        <span className="sr-only">{L('番茄钟', 'Pomodoro timer')}</span>
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label={L('撤销', 'Undo')} onClick={() => store.undo()}>
        <Undo2 />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={L('切换主题', 'Toggle theme')}
        onClick={() => {
          const dark = !document.documentElement.classList.contains('dark');
          localStorage.setItem('maharness-theme', dark ? 'dark' : 'light');
          document.documentElement.classList.toggle('dark', dark);
          document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        }}
      >
        {document.documentElement.classList.contains('dark') ? <Sun /> : <Moon />}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          const url = new URL(location.href);
          url.searchParams.set('lang', english ? 'zh' : 'en');
          location.assign(url);
        }}
      >
        {english ? '中' : 'EN'}
        <span className="sr-only">{L('切换到中文', 'Switch to English')}</span>
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label={L('快捷键', 'Keyboard shortcuts')} onClick={onHelp}>
        <CircleHelp />
      </Button>
    </header>
  );
}

function ViewSwitch({ view, prefs, setPrefs }: { view: string; prefs: Preferences; setPrefs: (patch: Partial<Preferences>) => void }) {
  if (view === 'focus') return <Focus prefs={prefs} setPrefs={setPrefs} />;
  if (view === 'tasks') return <Tasks prefs={prefs} setPrefs={setPrefs} />;
  if (view === 'notes') return <Notes />;
  if (view === 'projects') return <Projects />;
  if (view === 'review') return <Review />;
  return <Backups />;
}

interface CanvasProps {
  page: { title: string };
  data: WorkbenchState;
  error: string;
  view: string;
  prefs: Preferences;
  setPrefs: (patch: Partial<Preferences>) => void;
  onBackup: () => void;
}

function Canvas({ page, data, error, view, prefs, setPrefs, onBackup }: CanvasProps) {
  return (
    <main className="mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-7 p-5 md:p-8" data-testid="workbench-view">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <p className="font-display text-[12px] italic tracking-[0.08em] text-muted-foreground">Workbench</p>
          <h2 className="text-[30px] leading-tight font-medium tracking-[-0.03em]">{page.title}</h2>
          <p className="text-sm text-muted-foreground">
            {new Date().toLocaleDateString(english ? 'en-US' : 'zh-CN', { weekday: 'long', month: 'long', day: 'numeric' })}
          </p>
        </div>
        {data.meta.sample && (
          <Badge variant="outline" aria-hidden>
            {L('示例数据', 'Sample data')}
          </Badge>
        )}
      </div>
      {error && view !== 'backup' && (
        <Alert variant="destructive">
          <AlertTitle>{L('存储需要处理', 'Storage needs attention')}</AlertTitle>
          <AlertDescription>
            {error}
            <Button variant="outline" size="sm" onClick={onBackup}>
              {L('数据与备份', 'Data and backups')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <ViewSwitch view={view} prefs={prefs} setPrefs={setPrefs} />
    </main>
  );
}

interface ChromeProps {
  ui: WorkbenchUi;
  page: { title: string };
  data: WorkbenchState;
  error: string;
  prefs: Preferences;
  setPrefs: (patch: Partial<Preferences>) => void;
  clock: Clock | null;
  time: string;
}

export function WorkbenchChrome({ ui, page, data, error, prefs, setPrefs, clock, time }: ChromeProps) {
  return (
    <TooltipProvider>
      <SidebarProvider
        open={!prefs.navCollapsed}
        onOpenChange={(open) => setPrefs({ navCollapsed: !open })}
        style={{ '--sidebar-width': '13rem' } as CSSProperties}
        className="h-dvh min-h-0 overflow-hidden"
      >
        <Navigation view={ui.view} navigate={ui.setView} search={() => ui.setSearch(true)} />
        <SidebarInset className="workspace-canvas h-dvh min-w-0 overflow-hidden">
          <Header title={page.title} clock={clock} time={time} onPomo={() => ui.setPomoOpen(true)} onHelp={() => ui.setHelp(true)} />
          <ScrollArea className="min-h-0 flex-1">
            <Canvas
              page={page}
              data={data}
              error={error}
              view={ui.view}
              prefs={prefs}
              setPrefs={setPrefs}
              onBackup={() => ui.setView('backup')}
            />
          </ScrollArea>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}
