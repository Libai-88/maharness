import { Button } from '@/components/ui/button';
import type { ClaudeScanPayload } from '../../open-ecosystem-api';

export function HooksList({
  hooks,
  busyId,
  onApprove,
  onRun,
}: {
  hooks: ClaudeScanPayload['hooks'];
  busyId: string | null;
  onApprove: (hookId: string) => void;
  onRun: (hookId: string) => void;
}) {
  if (!hooks.length) return null;
  return (
    <div className="space-y-1.5" data-testid="claude-hooks-list">
      <div className="font-medium text-amber-700">
        外部 hooks（外部 shell 默认绝不自动执行；需逐条显式批准，且仅在手动点击后经沙箱运行）：
      </div>
      {hooks.map((h) => (
        <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2">
          <div className="min-w-0 flex-1">
            <div className="font-mono text-xs">
              {h.event}
              {h.matcher ? ` [${h.matcher}]` : ''}: {h.command}
            </div>
            <div className="text-xs text-muted-foreground">
              {h.approved ? '已批准（哈希未变时可在沙箱试运行）' : '未批准 · 当前状态：0 执行'}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {!h.approved && (
              <Button type="button" size="xs" variant="outline" disabled={busyId === h.id} onClick={() => onApprove(h.id)}>
                显式批准
              </Button>
            )}
            {h.approved && (
              <Button type="button" size="xs" variant="outline" disabled={busyId === h.id} onClick={() => onRun(h.id)}>
                沙箱试运行
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function SummaryLines({ scan }: { scan: ClaudeScanPayload }) {
  return (
    <>
      <div>
        子代理（{scan.agents.length}）：{scan.agents.map((a) => `${a.name}[${a.syncState}]`).join('、') || '无'}
      </div>
      <div>
        斜杠命令（{scan.commands.length}）：{scan.commands.map((c) => `/${c.name}[${c.syncState}]`).join('、') || '无'}
      </div>
      {scan.settingsWarnings.map((w) => (
        <div key={w} className="text-red-600">
          {w}
        </div>
      ))}
    </>
  );
}

export default function ClaudeImportShell(props: {
  workspace: string;
  setWorkspace: (v: string) => void;
  busy: boolean;
  scan: ClaudeScanPayload | null;
  importNote: string;
  hookOutput: string;
  hookBusyId: string | null;
  onPreview: () => void;
  onImport: () => void;
  onApprove: (id: string) => void;
  onRun: (id: string) => void;
}) {
  return (
    <section className="space-y-3 rounded-lg border p-4 text-sm" aria-labelledby="claude-import-title">
      <h2 id="claude-import-title" className="text-base font-semibold">
        导入 Claude Code 资产（.claude）
      </h2>
      <p className="text-xs text-muted-foreground">
        只读源文件映射为本地 persona（默认停用）与斜杠命令（支持 $ARGUMENTS）；外部 hooks 默认不执行。
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="min-w-[240px] flex-1 rounded-md border px-2.5 py-1.5 text-xs"
          placeholder="已登记工作区的绝对路径"
          value={props.workspace}
          onChange={(e) => props.setWorkspace(e.target.value)}
          aria-label="Claude 工作区路径"
        />
        <Button type="button" size="sm" variant="outline" disabled={props.busy || !props.workspace.trim()} onClick={props.onPreview}>
          扫描预览
        </Button>
        {props.scan && (
          <Button type="button" size="sm" disabled={props.busy} onClick={props.onImport}>
            导入全部 agents 与 commands
          </Button>
        )}
      </div>
      {props.scan && (
        <div className="space-y-2 text-xs">
          <SummaryLines scan={props.scan} />
          <HooksList hooks={props.scan.hooks} busyId={props.hookBusyId} onApprove={props.onApprove} onRun={props.onRun} />
          {props.importNote && (
            <div className="text-xs text-emerald-700" data-testid="claude-import-note">
              {props.importNote}
            </div>
          )}
          {props.hookOutput && <pre className="overflow-auto rounded bg-muted p-2 text-xs">{props.hookOutput}</pre>}
        </div>
      )}
    </section>
  );
}
