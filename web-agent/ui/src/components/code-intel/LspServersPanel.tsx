// ui/src/components/code-intel/LspServersPanel.tsx —— 设置页 Language Server（LSP）配置面板。
import { Plus } from 'lucide-react';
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
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { LspPresetWire, LspServerConfigWire } from '../../generated/contracts';
import { Notice } from '../settings-common';
import LspServerEditor from './LspServerEditor';
import LspServerRow from './LspServerRow';
import { useLspServersController } from './use-lsp-servers';

function PanelHeader({ count, disabled, onAdd }: { count: number; disabled: boolean; onAdd: () => void }) {
  return (
    <CardHeader>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="settings-form-kicker">代码智能 · Language Server</p>
          <CardTitle className="flex items-center gap-2">
            <span className="settings-state-dot" data-on={count > 0} aria-hidden="true" />
            Language Server（LSP）
          </CardTitle>
          <CardDescription>
            为 lsp_definition / lsp_references / lsp_workspace_symbols / lsp_rename 等工具配置本机 stdio language server。配置保存在
            config.json 的 codeIntel.lsp，可先探测命令并做真实 initialize 握手再保存。
          </CardDescription>
        </div>
        <Button type="button" size="sm" data-testid="lsp-add-server" onClick={onAdd} disabled={disabled}>
          <Plus />
          新增服务器
        </Button>
      </div>
    </CardHeader>
  );
}

function PresetBar({ presets, busy, onPick }: { presets: LspPresetWire[]; busy: boolean; onPick: (preset: LspPresetWire) => void }) {
  if (!presets.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="lsp-presets">
      <span className="text-xs text-muted-foreground">从预设添加：</span>
      {presets.map((preset) => (
        <Button
          key={preset.id}
          type="button"
          size="sm"
          variant="outline"
          data-testid={`lsp-preset-${preset.id}`}
          disabled={busy}
          title={preset.installHint}
          onClick={() => onPick(preset)}
        >
          {preset.label}
        </Button>
      ))}
    </div>
  );
}

function DeleteServerDialog({
  server,
  busy,
  onCancel,
  onConfirm,
}: {
  server: LspServerConfigWire | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={!!server} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除 language server「{server?.name}」？</AlertDialogTitle>
          <AlertDialogDescription>
            删除后对应扩展名的文件不再获得 LSP 导航、诊断与重构能力；本机已安装的 language server
            可执行文件不会被删除，正在运行的服务进程会随插件重载退出。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>再想想</AlertDialogCancel>
          <AlertDialogAction variant="destructive" data-testid="lsp-delete-confirm" disabled={busy} onClick={onConfirm}>
            删除服务器
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function LspServersPanel() {
  const c = useLspServersController();
  const servers = c.data?.servers ?? [];
  return (
    <Card className="settings-card" data-testid="lsp-servers-panel">
      <PanelHeader count={servers.length} disabled={c.loading || c.busy} onAdd={c.openCreate} />
      <CardContent className="flex flex-col gap-3">
        {c.error && <Notice ok={false}>{c.error}</Notice>}
        {c.data?.errors?.map((item) => (
          <Notice key={item} ok={false}>
            {item}
          </Notice>
        ))}
        <PresetBar presets={c.presets} busy={c.busy} onPick={c.openPreset} />
        {c.loading && !c.data ? <p className="text-sm text-muted-foreground">正在读取 LSP 配置…</p> : null}
        {c.data && servers.length === 0 && !c.editing ? (
          <div className="rounded-xl border border-dashed border-border/80 p-5 text-sm text-muted-foreground" data-testid="lsp-empty">
            还没有配置 language server。点「从预设添加」选 TypeScript / Python / Rust / C++ /
            Go，或手动新增；保存后用「探测并握手」确认真实可启动。
          </div>
        ) : null}
        {c.editing && (
          <LspServerEditor
            editing={c.editing}
            busy={c.busy}
            error={c.draftError}
            testing={c.testingDraft}
            result={c.draftResult}
            onChange={c.changeDraft}
            onSave={() => void c.saveDraft()}
            onCancel={c.cancel}
            onTest={() => void c.testDraft()}
          />
        )}
        {servers.length > 0 && (
          <ul className="flex flex-col gap-2.5" aria-label="language server 列表">
            {servers.map((server) => (
              <LspServerRow
                key={server.name}
                server={server}
                busy={c.busy}
                testing={c.testingKey === `saved:${server.name}`}
                result={c.results[server.name]}
                onTest={() => void c.testSaved(server.name)}
                onEdit={() => c.openEdit(server)}
                onDelete={() => c.setPendingDelete(server)}
              />
            ))}
          </ul>
        )}
      </CardContent>
      <DeleteServerDialog
        server={c.pendingDelete}
        busy={c.busy}
        onCancel={() => c.setPendingDelete(null)}
        onConfirm={() => void c.confirmDelete()}
      />
    </Card>
  );
}
