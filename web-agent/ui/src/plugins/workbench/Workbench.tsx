import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react';
import {
  BriefcaseBusiness,
  CalendarCheck,
  CheckSquare,
  CircleHelp,
  Database,
  FolderKanban,
  Lightbulb,
  Moon,
  Search,
  Sun,
  Undo2,
} from 'lucide-react';
import { toast } from 'sonner';
import { removeRecords, type Kind } from '../../../../plugins/workbench/model';
import { WorkbenchStore } from './store';
import { useWorkbenchShortcuts } from './use-workbench-shortcuts';
import { useWorkbenchPrefs } from './use-workbench-prefs';
import { useWorkbenchClock } from './use-workbench-clock';
import { HelpDialog, PomoDialog, SearchDialog } from './WorkbenchDialogs';
import { WorkbenchContext, type Editor } from './shared';
import Tasks from './Tasks';
import { Focus, Notes, Projects } from './Views';
import { Backups, Review } from './Reports';
import RecordEditor from './RecordEditor';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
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

const english = new URLSearchParams(location.search).get('lang') === 'en';
const L = (zh: string, en: string) => (english ? en : zh);
const store = new WorkbenchStore(english);
const navigation = [
  { id: 'focus', title: L('今日聚焦', 'Today'), icon: CalendarCheck },
  { id: 'tasks', title: L('任务', 'Tasks'), icon: CheckSquare },
  { id: 'notes', title: L('灵感', 'Notes'), icon: Lightbulb },
  { id: 'projects', title: L('项目', 'Projects'), icon: FolderKanban },
  { id: 'review', title: L('复盘', 'Review'), icon: BriefcaseBusiness },
  { id: 'backup', title: L('数据与备份', 'Data and backups'), icon: Database },
];
function pageOf(view: string) {
  const page = navigation.find((item) => item.id === view);
  if (!page) throw new Error(`UNKNOWN_VIEW: ${view}`);
  return page;
}
function Navigation({ view, navigate, search }: { view: string; navigate: (view: string) => void; search: () => void }) {
  const { setOpenMobile } = useSidebar(),
    { connection } = useSyncExternalStore(store.subscribe, store.getSnapshot);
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
      <SidebarRail />
    </Sidebar>
  );
}
export default function Workbench() {
  const { data: storedData, connection } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const data = { ...storedData, tasks: storedData.tasks.filter((task) => task.lifecycle !== 'archived') };
  const [view, setView] = useState('focus');
  const { prefs, setPrefs } = useWorkbenchPrefs();
  const [editor, setEditor] = useState<Editor | null>(null),
    [search, setSearch] = useState(false),
    [help, setHelp] = useState(false),
    [pomoOpen, setPomoOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<{ title: string; description: string; action: () => void } | null>(null);
  const { clock, time, pomoTask, setPomoTask, setClock, startPomo: startFocus } = useWorkbenchClock({ store, prefs, L });
  const startPomo = (id: string) => {
    startFocus(id);
    setPomoOpen(true);
  };
  const remove = (kind: Kind, ids: string[]) => {
    store.commit((draft) => removeRecords(draft, kind, ids));
    toast.success(L('已移至回收站', 'Moved to recycle bin'), {
      action: {
        label: L('撤销', 'Undo'),
        onClick: () => {
          store.undo();
        },
      },
    });
  };
  useEffect(() => {
    store.start().then(() => {
      const connection = store.getSnapshot().connection;
      if (connection.name && !connection.active) setView('backup');
    });
  }, []);
  useWorkbenchShortcuts({
    store,
    viewIds: navigation.map((item) => item.id),
    setView,
    setSearch,
    setEditor,
    setHelp,
  });
  const edit = (next: Editor) => {
    setSearch(false);
    setEditor(next);
  };
  const page = pageOf(view);
  return (
    <WorkbenchContext.Provider
      value={{
        data,
        store,
        L,
        english,
        edit,
        remove,
        startPomo,
        confirm: (title, action, description = L('请确认此操作。', 'Please confirm this action.')) =>
          setConfirmation({ title, description, action }),
      }}
    >
      <TooltipProvider>
        <SidebarProvider
          open={!prefs.navCollapsed}
          onOpenChange={(open) => setPrefs({ navCollapsed: !open })}
          style={{ '--sidebar-width': '13rem' } as CSSProperties}
          className="h-dvh min-h-0 overflow-hidden"
        >
          <Navigation view={view} navigate={setView} search={() => setSearch(true)} />
          <SidebarInset className="workspace-canvas h-dvh min-w-0 overflow-hidden">
            <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border/70 bg-background/65 px-5 backdrop-blur-xl">
              <SidebarTrigger aria-label={L('切换导航', 'Toggle navigation')} />
              <h1 className="min-w-0 flex-1 truncate text-[15px] font-medium">{page.title}</h1>
              <Button variant="ghost" size="sm" onClick={() => setPomoOpen(true)}>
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
              <Button variant="ghost" size="icon-sm" aria-label={L('快捷键', 'Keyboard shortcuts')} onClick={() => setHelp(true)}>
                <CircleHelp />
              </Button>
            </header>
            <ScrollArea className="min-h-0 flex-1">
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
                {connection.error && view !== 'backup' && (
                  <Alert variant="destructive">
                    <AlertTitle>{L('存储需要处理', 'Storage needs attention')}</AlertTitle>
                    <AlertDescription>
                      {connection.error}
                      <Button variant="outline" size="sm" onClick={() => setView('backup')}>
                        {L('数据与备份', 'Data and backups')}
                      </Button>
                    </AlertDescription>
                  </Alert>
                )}
                {view === 'focus' ? (
                  <Focus prefs={prefs} setPrefs={setPrefs} />
                ) : view === 'tasks' ? (
                  <Tasks prefs={prefs} setPrefs={setPrefs} />
                ) : view === 'notes' ? (
                  <Notes />
                ) : view === 'projects' ? (
                  <Projects />
                ) : view === 'review' ? (
                  <Review />
                ) : (
                  <Backups />
                )}
              </main>
            </ScrollArea>
          </SidebarInset>
        </SidebarProvider>
      </TooltipProvider>
      {editor && <RecordEditor key={`${editor.kind}:${editor.id || 'new'}`} editor={editor} close={() => setEditor(null)} />}
      <SearchDialog open={search} onOpenChange={setSearch} L={L} data={data} edit={edit} />
      <PomoDialog
        open={pomoOpen}
        onOpenChange={setPomoOpen}
        L={L}
        running={!!clock}
        breakTime={clock?.phase === 'break'}
        time={time}
        clockTask={clock?.task || ''}
        pomoTask={pomoTask}
        tasks={data.tasks}
        pomoMin={prefs.pomoMin}
        pomoBreak={prefs.pomoBreak}
        setPrefs={setPrefs}
        setPomoTask={setPomoTask}
        startPomo={startPomo}
        stop={() => setClock(null)}
      />
      <HelpDialog open={help} onOpenChange={setHelp} L={L} />
      <AlertDialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{L('取消', 'Cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirmation?.action()}>{L('确认', 'Confirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </WorkbenchContext.Provider>
  );
}
