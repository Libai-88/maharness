import { useSyncExternalStore } from 'react';
import { BriefcaseBusiness, Database, Search } from 'lucide-react';
import { L, navigation, store } from './workbench-runtime';
import { sidebarCounts } from './workbench-utils';
import { Kbd } from '@/components/ui/kbd';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar';

function NavFooter({ navigate }: { navigate: (view: string) => void }) {
  const { setOpenMobile } = useSidebar();
  const { connection } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <SidebarFooter className="wb-rail-foot">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            className="wb-storage-btn"
            onClick={() => {
              navigate('backup');
              setOpenMobile(false);
            }}
            tooltip={connection.name || L('浏览器存储', 'Browser storage')}
          >
            <Database aria-hidden />
            <span className="wb-storage-dot" data-online={connection.active} aria-hidden />
            <span className="wb-storage-label">{connection.active ? connection.name : L('存储未连接', 'Storage disconnected')}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarFooter>
  );
}

function RailBrand({ navigate }: { navigate: (view: string) => void }) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton size="lg" className="wb-brand-btn" onClick={() => navigate('focus')} tooltip={L('办公工作台', 'Workbench')}>
        <span className="wb-brand-glyph" aria-hidden>
          <BriefcaseBusiness />
        </span>
        <span className="wb-brand-copy">
          <span className="wb-brand-kicker" aria-hidden>
            WORKBENCH
          </span>
          <span className="wb-brand-name">{L('办公工作台', 'Workbench')}</span>
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function NavRow({
  item,
  index,
  view,
  count,
  onPick,
}: {
  item: (typeof navigation)[number];
  index: number;
  view: string;
  count: number;
  onPick: (id: string) => void;
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className="wb-nav-btn"
        data-nav-id={item.id}
        isActive={view === item.id}
        onClick={() => onPick(item.id)}
        tooltip={item.title}
      >
        <span className="wb-nav-no" aria-hidden>
          {String(index + 1).padStart(2, '0')}
        </span>
        <span className="wb-nav-icon" aria-hidden>
          <item.icon />
        </span>
        <span className="wb-nav-label">{item.title}</span>
        {count > 0 && (
          <span className="wb-nav-count" data-kind={item.id} aria-hidden>
            {count}
          </span>
        )}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

export function WorkbenchNav({ view, navigate, search }: { view: string; navigate: (view: string) => void; search: () => void }) {
  const { setOpenMobile } = useSidebar();
  const { data } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const counts = sidebarCounts(data.tasks, data.projects, data.bin);
  const badgeFor = (id: string) => (id === 'tasks' ? counts.tasks : id === 'projects' ? counts.projects : id === 'backup' ? counts.bin : 0);
  const pick = (id: string) => {
    navigate(id);
    setOpenMobile(false);
  };
  return (
    <Sidebar collapsible="icon" className="wb-rail">
      <SidebarHeader className="wb-rail-head">
        <SidebarMenu>
          <RailBrand navigate={navigate} />
          <SidebarMenuItem>
            <SidebarMenuButton className="wb-search-btn" onClick={search} tooltip={L('搜索', 'Search')}>
              <Search aria-hidden />
              <span className="wb-search-label">{L('搜索', 'Search')}</span>
              <Kbd className="wb-rail-kbd ml-auto">⌘ K</Kbd>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent className="wb-rail-content">
        <SidebarGroup className="wb-rail-group">
          <p className="wb-rail-label" aria-hidden>
            {L('工位索引', 'STATIONS')}
          </p>
          <SidebarGroupContent>
            <SidebarMenu>
              {navigation.map((item, index) => (
                <NavRow key={item.id} item={item} index={index} view={view} count={badgeFor(item.id)} onPick={pick} />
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
