import type { WorkbenchState } from '../../../../plugins/workbench/model';
import type { Preferences } from './Tasks';
import { english, L, navigation } from './workbench-runtime';
import Tasks from './Tasks';
import { Focus, Notes, Projects } from './Views';
import { Backups, Review } from './Reports';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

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
  view: string;
  data: WorkbenchState;
  error: string;
  prefs: Preferences;
  setPrefs: (patch: Partial<Preferences>) => void;
  onBackup: () => void;
}

export default function WorkbenchCanvas({ page, view, data, error, prefs, setPrefs, onBackup }: CanvasProps) {
  const index =
    Math.max(
      0,
      navigation.findIndex((item) => item.id === view),
    ) + 1;
  return (
    <main className="wb-canvas" data-testid="workbench-view">
      <div className="wb-sheet">
        <header className="wb-page-head">
          <div className="wb-page-heading">
            <p className="wb-eyebrow" aria-hidden>
              WB / {String(index).padStart(2, '0')} · {L('工位台', 'STUDIO DESK')}
            </p>
            <div className="wb-page-title-row">
              <h2>{page.title}</h2>
              {data.meta.sample && (
                <Badge variant="outline" className="wb-sample-badge" aria-hidden>
                  {L('示例数据', 'Sample data')}
                </Badge>
              )}
            </div>
            <p className="wb-page-date">
              {new Date().toLocaleDateString(english ? 'en-US' : 'zh-CN', { weekday: 'long', month: 'long', day: 'numeric' })}
            </p>
          </div>
          <div className="wb-page-rule" aria-hidden>
            <span />
            <span />
            <span />
          </div>
        </header>
        {error && view !== 'backup' && (
          <Alert variant="destructive" className="wb-alert wb-alert-error">
            <AlertTitle>{L('存储需要处理', 'Storage needs attention')}</AlertTitle>
            <AlertDescription>
              {error}
              <Button variant="outline" size="sm" onClick={onBackup}>
                {L('数据与备份', 'Data and backups')}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <div className="wb-view-body">
          <ViewSwitch view={view} prefs={prefs} setPrefs={setPrefs} />
        </div>
      </div>
    </main>
  );
}
