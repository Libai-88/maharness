import { useRef, useState, useSyncExternalStore } from 'react';
import { Download, RefreshCw, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { day, live, markdown, removeRecords, type WorkbenchState } from '../../../../plugins/workbench/model';
import { RecycleBinPanel } from './BinPanel';
import { Choice, download, useWorkbench } from './shared';
import { readImport, type WorkbenchStore } from './store';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

interface ConnectionView {
  active: boolean;
  busy: boolean;
  error: string;
  name: string;
}

function exportBackup(store: WorkbenchStore, total: number, json: boolean, english: boolean) {
  store.commit((draft) => {
    draft.meta.lastExport = Date.now();
    draft.meta.itemsAtExport = total;
  }, false);
  const current = store.getSnapshot().data;
  download(
    json ? JSON.stringify({ ...current, app: 'workbench', savedAt: new Date().toISOString() }, null, 2) : markdown(current, english),
    `workbench-${day()}.${json ? 'json' : 'md'}`,
    json ? 'application/json' : undefined,
  );
}

function clearRecords(draft: WorkbenchState, sample: boolean) {
  for (const [kind, key] of [
    ['task', 'tasks'],
    ['note', 'notes'],
    ['proj', 'projects'],
  ] as const)
    removeRecords(
      draft,
      kind,
      draft[key].filter((record) => !sample || record._s).map((record) => record.id),
    );
  draft.meta.sample = false;
  if (!sample) {
    for (const date of Object.keys(draft.diary)) {
      draft.diary[date] = '';
      draft.diaryTs[date] = Date.now();
    }
    draft.meta.pomoLog = {};
  }
}

function ExportPanel({ total, lastExport, onExport }: { total: number; lastExport: number; onExport: (json: boolean) => void }) {
  const { L } = useWorkbench();
  return (
    <section className="wb-panel wb-export-panel">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <p className="wb-panel-kicker" aria-hidden>
            BACKUP SHELF · 01
          </p>
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              01
            </span>{' '}
            {L('数据与备份', 'Data and backups')}
          </h3>
          <p className="wb-panel-desc">
            {total} {L('条记录', 'records')}
            {lastExport ? ` · ${L('最近导出', 'Last exported')} ${new Date(lastExport).toLocaleString()}` : ''}
          </p>
        </div>
      </header>
      <div className="wb-panel-body wb-export-body">
        <Button variant="outline" className="wb-export-btn" onClick={() => onExport(true)}>
          <Download data-icon="inline-start" aria-hidden />
          {L('导出 JSON', 'Export JSON')}
        </Button>
        <Button variant="outline" className="wb-export-btn" onClick={() => onExport(false)}>
          <Download data-icon="inline-start" aria-hidden />
          {L('导出 Markdown', 'Export Markdown')}
        </Button>
      </div>
      <footer className="wb-panel-foot">
        <p className="wb-panel-note">
          {L('数据保存于应用存储，可导出 JSON 备份。', 'Data saves to application storage. Export JSON for backup.')}
        </p>
      </footer>
    </section>
  );
}

function ImportFileField({
  input,
  busy,
  onFile,
}: {
  input: React.RefObject<HTMLInputElement | null>;
  busy: boolean;
  onFile: (event: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  const { L } = useWorkbench();
  return (
    <Field className="wb-import-file">
      <FieldLabel htmlFor="workbench-import">{L('JSON 备份文件', 'JSON backup file')}</FieldLabel>
      <Input
        ref={input}
        id="workbench-import"
        className="hidden"
        type="file"
        accept=".json,application/json"
        disabled={busy}
        onChange={onFile}
      />
      <div className="wb-import-drop" aria-hidden>
        <Upload />
        <span>
          {L(
            '使用下方“选择备份”按钮选取本工作台导出的 JSON 文件',
            'Use “Choose backup” below to pick a JSON file exported from this workbench',
          )}
        </span>
      </div>
    </Field>
  );
}

function ImportModeField({ mode, setMode }: { mode: string; setMode: (value: string) => void }) {
  const { L } = useWorkbench();
  return (
    <Field>
      <FieldLabel>{L('导入方式', 'Import mode')}</FieldLabel>
      <Choice
        label={L('导入方式', 'Import mode')}
        value={mode}
        onChange={setMode}
        options={[
          ['merge', L('合并导入', 'Merge')],
          ['replace', L('覆盖导入', 'Replace')],
        ]}
      />
    </Field>
  );
}

function ImportPanel({ run, busy }: { run: (action: () => Promise<unknown>) => void; busy: boolean }) {
  const { store, L, confirm } = useWorkbench();
  const [mode, setMode] = useState('merge');
  const input = useRef<HTMLInputElement>(null);
  const importData = (incoming: WorkbenchState) =>
    void run(async () => {
      await store.importData(incoming, mode === 'replace');
      toast.success(L('导入完成', 'Import complete'));
    });
  const onFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    void run(async () => {
      const incoming = readImport(await file.text());
      if (mode === 'replace')
        confirm(
          L('覆盖当前工作台？', 'Replace current workbench?'),
          () => importData(incoming),
          L('请先导出当前数据作为备份。', 'Export your current data before replacing it.'),
        );
      else importData(incoming);
    });
    event.target.value = '';
  };
  return (
    <section className="wb-panel wb-import-panel">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              02
            </span>{' '}
            {L('导入数据', 'Import data')}
          </h3>
          <p className="wb-panel-desc">
            {L('合并保留本地已有记录，覆盖使用备份中的完整内容。', 'Merge keeps existing local records. Replace uses the complete backup.')}
          </p>
        </div>
      </header>
      <div className="wb-panel-body wb-import-body">
        <ImportModeField mode={mode} setMode={setMode} />
        <ImportFileField input={input} busy={busy} onFile={onFile} />
      </div>
      <footer className="wb-panel-foot">
        <Button variant="outline" disabled={busy} onClick={() => input.current?.click()}>
          <Upload data-icon="inline-start" aria-hidden />
          {L('选择备份', 'Choose backup')}
        </Button>
      </footer>
    </section>
  );
}

function migrateLegacy(
  store: WorkbenchStore,
  run: (action: () => Promise<unknown>) => void,
  confirm: ReturnType<typeof useWorkbench>['confirm'],
) {
  try {
    const legacy = store.legacyData();
    if (!legacy) {
      toast.info('没有浏览器历史数据');
      return;
    }
    confirm(
      '导入浏览器历史数据？',
      () => void run(() => store.importLegacy()),
      `${legacy.tasks.filter((t) => !t._s).length} 个事项，${legacy.notes.filter((n) => !n._s).length} 条笔记，${legacy.projects.filter((p) => !p._s).length} 个项目；按更新时间合并，同 ID 冲突保留较新记录。`,
    );
  } catch (error) {
    toast.error(String(error));
  }
}

function StoragePanel({ connection, run }: { connection: ConnectionView; run: (action: () => Promise<unknown>) => void }) {
  const { store, L, confirm } = useWorkbench();
  return (
    <section className="wb-panel wb-storage-panel">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              03
            </span>{' '}
            {L('应用存储', 'Application storage')}
          </h3>
          <p className="wb-panel-desc">
            <span className="wb-storage-dot" data-online={connection.active} aria-hidden /> {connection.name}
          </p>
        </div>
      </header>
      <div className="wb-panel-body wb-storage-body">
        {connection.error && (
          <Alert variant="destructive">
            <AlertTitle>保存需要处理</AlertTitle>
            <AlertDescription>{connection.error}。未提交内容仍保留在当前页面，请先导出备份。</AlertDescription>
          </Alert>
        )}
      </div>
      <footer className="wb-panel-foot wb-storage-actions">
        <Button variant="outline" disabled={connection.busy} onClick={() => void store.sync()}>
          <RefreshCw aria-hidden />
          保存并刷新
        </Button>
        <Button
          variant="outline"
          onClick={() => confirm('重新载入应用数据？', () => void store.refresh(true), '当前未保存内容将被替换，请先导出。')}
        >
          重新载入
        </Button>
        <Button variant="outline" onClick={() => migrateLegacy(store, run, confirm)}>
          导入浏览器历史
        </Button>
      </footer>
    </section>
  );
}

function healthReport(data: WorkbenchState, L: ReturnType<typeof useWorkbench>['L']) {
  const all = [...data.tasks, ...data.notes, ...data.projects];
  const ids = new Set(all.map((item) => item.id));
  const orphan = data.tasks.filter((task) => task.pid && !data.projects.some((project) => project.id === task.pid)).length;
  return ids.size === all.length && !orphan
    ? L('记录完整，未发现重复 ID 或失效的项目关联。', 'Records are consistent. No duplicate IDs or orphaned project links.')
    : L('存在重复 ID 或失效关联，请导出备份后检查。', 'Duplicate IDs or orphaned links found. Export a backup and inspect it.');
}

function MaintenancePanel({ onClear }: { onClear: (sample: boolean) => void }) {
  const { data, L } = useWorkbench();
  const [health, setHealth] = useState<string | null>(null);
  const sample = [...data.tasks, ...data.notes, ...data.projects].some((item) => item._s);
  return (
    <section className="wb-panel wb-maintenance-panel">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              05
            </span>{' '}
            {L('数据维护', 'Data maintenance')}
          </h3>
          <p className="wb-panel-desc">{L('检查完整性，或整理工作台记录。', 'Check integrity or manage workbench records.')}</p>
        </div>
      </header>
      <div className="wb-panel-body wb-maint-body">
        {health && (
          <Alert className="wb-health-note">
            <AlertTitle>{L('健康检查', 'Health check')}</AlertTitle>
            <AlertDescription>{health}</AlertDescription>
          </Alert>
        )}
        <p className="wb-maint-stats">
          {L('未完成', 'Open')}: {data.tasks.filter(live).length} · {L('任务', 'Tasks')}: {data.tasks.length} · {L('项目', 'Projects')}:{' '}
          {data.projects.length} · {L('灵感', 'Notes')}: {data.notes.length}
        </p>
      </div>
      <footer className="wb-panel-foot wb-maint-actions">
        <Button variant="outline" onClick={() => setHealth(healthReport(data, L))}>
          {L('健康检查', 'Health check')}
        </Button>
        <Button variant="outline" disabled={!sample} onClick={() => onClear(true)}>
          {L('清空示例', 'Clear samples')}
        </Button>
        <Button variant="destructive" onClick={() => onClear(false)}>
          {L('清空全部数据', 'Clear all data')}
        </Button>
      </footer>
    </section>
  );
}

function useBusyRunner() {
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  };
  return { busy, run: (action: () => Promise<unknown>) => void run(action) };
}

export function Backups() {
  const { data, store, L, english, confirm } = useWorkbench();
  const { connection } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { busy, run } = useBusyRunner();
  const total = data.tasks.length + data.notes.length + data.projects.length;
  const clear = (sample: boolean) =>
    confirm(
      sample ? L('清空示例数据？', 'Clear sample records?') : L('清空全部数据？', 'Clear all data?'),
      () => store.commit((draft) => clearRecords(draft, sample)),
      L('任务、项目和灵感可从回收站恢复。', 'Tasks, projects and notes can be restored from the recycle bin.'),
    );
  return (
    <div className="wb-backups">
      <ExportPanel total={total} lastExport={data.meta.lastExport || 0} onExport={(json) => exportBackup(store, total, json, english)} />
      <div className="wb-backups-grid">
        <ImportPanel run={run} busy={busy} />
        <StoragePanel connection={connection} run={run} />
      </div>
      <div className="wb-backups-grid">
        <RecycleBinPanel />
        <MaintenancePanel onClear={clear} />
      </div>
    </div>
  );
}
