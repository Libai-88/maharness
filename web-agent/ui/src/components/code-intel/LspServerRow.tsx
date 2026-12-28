// ui/src/components/code-intel/LspServerRow.tsx —— 单个已保存 language server 的展示、测试与操作。
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { LspHandshakeResponse, LspServerConfigWire } from '../../generated/contracts';
import LspHandshakeNotice from './LspHandshakeNotice';

interface LspServerRowProps {
  server: LspServerConfigWire;
  busy: boolean;
  testing: boolean;
  result?: LspHandshakeResponse;
  onTest: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export default function LspServerRow({ server, busy, testing, result, onTest, onEdit, onDelete }: LspServerRowProps) {
  const commandLine = [server.command, ...(server.args ?? [])].join(' ');
  return (
    <li className="rounded-xl border border-border/80 bg-card p-3.5" data-testid={`lsp-row-${server.name}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="settings-state-dot" data-on="true" aria-hidden="true" />
            <span className="text-sm font-medium">{server.name}</span>
            {server.extensions.map((ext) => (
              <Badge key={ext} variant="outline" className="font-mono text-[11px]">
                {ext}
              </Badge>
            ))}
          </div>
          <p className="mt-1 break-all font-mono text-xs text-muted-foreground" title={commandLine}>
            {commandLine}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid={`lsp-test-${server.name}`}
            disabled={busy || testing}
            onClick={onTest}
          >
            {testing ? '测试中…' : '探测并握手'}
          </Button>
          <Button type="button" size="sm" variant="ghost" data-testid={`lsp-edit-${server.name}`} disabled={busy} onClick={onEdit}>
            编辑
          </Button>
          <Button type="button" size="sm" variant="ghost" data-testid={`lsp-delete-${server.name}`} disabled={busy} onClick={onDelete}>
            删除
          </Button>
        </div>
      </div>
      {result && (
        <div className="mt-3">
          <LspHandshakeNotice result={result} testId={`lsp-result-${server.name}`} />
        </div>
      )}
    </li>
  );
}
