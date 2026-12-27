import { RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { McpServerAdminItem, McpToolState } from '../../mcp-admin-api';

interface Props {
  server: McpServerAdminItem;
  busyKey: string | null;
  onToggle: (tool: string, patch: { enabled?: boolean; approval?: boolean }) => void;
  onClear: (tool: string) => void;
}

function PolicyRow({ server, state, busyKey, onToggle, onClear }: Props & { state: McpToolState }) {
  const overridden = Boolean(server.toolPolicies[state.name]);
  const rowBusy = busyKey === `tool:${server.name}:${state.name}`;
  return (
    <TableRow data-testid={`mcp-tool-row-${state.name}`} className={rowBusy ? 'opacity-60' : undefined}>
      <TableCell>
        <div className="flex flex-col gap-0.5">
          <span className="font-medium font-mono text-xs">{state.name}</span>
          <span className="text-[11px] text-muted-foreground">{state.exposedName}</span>
        </div>
      </TableCell>
      <TableCell>{overridden ? <Badge variant="secondary">已自定义</Badge> : <Badge variant="outline">继承默认</Badge>}</TableCell>
      <TableCell className="text-center">
        <Switch
          checked={state.enabled}
          disabled={rowBusy || busyKey !== null}
          aria-label={`启用工具 ${state.name}`}
          onCheckedChange={(checked) => onToggle(state.name, { enabled: checked })}
        />
      </TableCell>
      <TableCell className="text-center">
        <Switch
          checked={state.approval}
          disabled={rowBusy || busyKey !== null || !state.enabled}
          aria-label={`工具 ${state.name} 需审批`}
          onCheckedChange={(checked) => onToggle(state.name, { approval: checked })}
        />
      </TableCell>
      <TableCell className="text-right">
        {overridden ? (
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`重置 ${state.name} 策略`} onClick={() => onClear(state.name)}>
            <RotateCcw className="size-3.5" />
          </Button>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

export default function McpToolPolicyTable(props: Props) {
  const { server } = props;
  if (server.toolStates.length === 0) {
    return (
      <p className="py-6 text-center text-muted-foreground text-xs">该服务器当前没有暴露工具（连接中、未启动或全部未在 allowlist 内）。</p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>工具名称</TableHead>
            <TableHead>来源</TableHead>
            <TableHead className="w-24 text-center">允许调用</TableHead>
            <TableHead className="w-24 text-center">需要审批</TableHead>
            <TableHead className="w-14 text-right">重置</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {server.toolStates.map((state) => (
            <PolicyRow key={state.name} {...props} state={state} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
