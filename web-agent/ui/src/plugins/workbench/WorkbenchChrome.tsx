import type { CSSProperties } from 'react';
import type { WorkbenchState } from '../../../../plugins/workbench/model';
import type { Clock } from './use-workbench-clock';
import type { WorkbenchUi } from './use-workbench-ui';
import type { Preferences } from './Tasks';
import { WorkbenchNav } from './WorkbenchNav';
import { WorkbenchTopbar } from './WorkbenchTopbar';
import WorkbenchCanvas from './WorkbenchCanvas';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';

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
        className="wb-shell h-dvh min-h-0 overflow-hidden"
      >
        <WorkbenchNav view={ui.view} navigate={ui.setView} search={() => ui.setSearch(true)} />
        <SidebarInset className="wb-inset h-dvh min-w-0 overflow-hidden">
          <WorkbenchTopbar
            title={page.title}
            view={ui.view}
            clock={clock}
            time={time}
            pomoMin={prefs.pomoMin}
            onPomo={() => ui.setPomoOpen(true)}
            onHelp={() => ui.setHelp(true)}
          />
          <ScrollArea className="wb-scroll min-h-0 flex-1">
            <WorkbenchCanvas
              page={page}
              view={ui.view}
              data={data}
              error={error}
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
