import { useCallback, useEffect, useMemo, useState } from 'react';
import { PlugZap, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { type McpReconnectConfig, mcpAdminApi, type McpServerAdminItem } from '../../mcp-admin-api';
import { Notice, SettingsHeading } from '../settings-common';
import McpPromptsBrowser from './McpPromptsBrowser';
import McpServersSection from './McpServersSection';
import McpTemplateLibrary from './McpTemplateLibrary';
import McpToolPolicyTable from './McpToolPolicyTable';

type RunFn = <T>(key: string, fn: () => Promise<T>) => Promise<T | undefined>;

function useMcpServers() {
  const [servers, setServers] = useState<McpServerAdminItem[] | null>(null);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const res = await mcpAdminApi.listServers();
      const list = Array.isArray(res.servers) ? res.servers : [];
      setServers(list);
      setSelectedName((prev) => (prev && list.some((s) => s.name === prev) ? prev : (list[0]?.name ?? null)));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const run: RunFn = useCallback(
    async (key, fn) => {
      if (busyKey) return undefined;
      setBusyKey(key);
      try {
        return await fn();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        return undefined;
      } finally {
        setBusyKey(null);
      }
    },
    [busyKey],
  );
  const replaceServer = (updated: McpServerAdminItem) =>
    setServers((prev) =>
      (prev ?? []).map((s) =>
        s.name === updated?.name
          ? { ...s, ...updated, toolStates: Array.isArray(updated.toolStates) ? updated.toolStates : s.toolStates }
          : s,
      ),
    );
  const selected = useMemo(() => servers?.find((s) => s.name === selectedName) ?? null, [servers, selectedName]);
  return { servers, selectedName, setSelectedName, busyKey, error, load, run, replaceServer, selected };
}

function useServerCallbacks(s: ReturnType<typeof useMcpServers>) {
  const onReconnect = (name: string) =>
    void s.run(`reconnect:${name}`, async () => {
      const res = await mcpAdminApi.reconnect(name);
      s.replaceServer(res.server);
      if (res.ok) toast.success(`已重连「${name}」`);
      else toast.warning(`重连「${name}」未成功：${res.error ?? '请检查服务是否在线'}`);
    });
  const onResetRetry = (name: string) =>
    void s.run(`retry:${name}`, async () => {
      const res = await mcpAdminApi.resetRetry(name);
      s.replaceServer(res.server);
      toast.success('自动重连退避计数已复位');
    });
  const onUpdatePolicy = (name: string, input: { approval?: boolean; prompts?: string[]; reconnect?: Partial<McpReconnectConfig> }) =>
    void s.run(`policy:${name}`, async () => {
      const res = await mcpAdminApi.updateServerPolicy(name, input);
      s.replaceServer(res.server);
      toast.success('服务器策略已更新');
    });
  return { onReconnect, onResetRetry, onUpdatePolicy };
}

function ToolMatrixCard({
  selected,
  busyKey,
  run,
  replaceServer,
}: {
  selected: McpServerAdminItem | null;
  busyKey: string | null;
  run: RunFn;
  replaceServer: (s: McpServerAdminItem) => void;
}) {
  const applyPolicy = (tool: string, payload: { enabled?: boolean; approval?: boolean; parallel?: boolean; clear?: boolean }) => {
    if (!selected) return;
    const name = selected.name;
    void run(`tool:${name}:${tool}`, async () => {
      const res = await mcpAdminApi.setToolPolicy(name, { tool, ...payload });
      replaceServer(res.server);
    });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>工具策略矩阵{selected ? ` · ${selected.name}` : ''}</CardTitle>
        <CardDescription>
          {selected
            ? `已加载 ${selected.toolStates.length} 个工具状态；关闭「需要审批」只影响该 MCP 工具，内置工具审批不受影响。`
            : '选择上方服务器卡片以配置其工具策略。'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {selected ? (
          <McpToolPolicyTable
            server={selected}
            busyKey={busyKey}
            onToggle={(tool, patch) => applyPolicy(tool, patch)}
            onClear={(tool) => applyPolicy(tool, { clear: true })}
          />
        ) : (
          <p className="text-muted-foreground text-xs">暂无选中的服务器。</p>
        )}
      </CardContent>
    </Card>
  );
}

function PromptAndTemplateCards({ servers, selectedName }: { servers: McpServerAdminItem[]; selectedName: string | null }) {
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>远程 Prompt 浏览</CardTitle>
          <CardDescription>严格遵守服务器 prompts allowlist；外部返回内容一律标记为不可信参考资料。</CardDescription>
        </CardHeader>
        <CardContent>
          <McpPromptsBrowser servers={servers} selectedName={selectedName} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Prompt 模板工作台</CardTitle>
          <CardDescription>把高频提示词模板化，支持 {'{{变量}}'} 参数渲染预览与 JSON 导入导出（三种冲突合并策略）。</CardDescription>
        </CardHeader>
        <CardContent>
          <McpTemplateLibrary />
        </CardContent>
      </Card>
    </>
  );
}

function McpAdminBody({ s, cb }: { s: ReturnType<typeof useMcpServers>; cb: ReturnType<typeof useServerCallbacks> }) {
  if (!s.servers) return null;
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <PlugZap className="size-4" />
            已配置服务器（{s.servers.length}）
          </CardTitle>
          <CardDescription>修改工具启用/审批或默认策略会立即热重载工具注册，无需重启会话；环境变量与 Header 仅展示键名。</CardDescription>
        </CardHeader>
        <CardContent>
          <McpServersSection servers={s.servers} selectedName={s.selectedName} onSelect={s.setSelectedName} busyKey={s.busyKey} {...cb} />
        </CardContent>
      </Card>
      <ToolMatrixCard selected={s.selected} busyKey={s.busyKey} run={s.run} replaceServer={s.replaceServer} />
      <PromptAndTemplateCards servers={s.servers} selectedName={s.selectedName} />
    </>
  );
}

export default function McpAdminSection() {
  const s = useMcpServers();
  const cb = useServerCallbacks(s);
  return (
    <div className="settings-advanced flex flex-col gap-5">
      <SettingsHeading
        index="06"
        title="MCP 服务"
        description="对标 MCP Inspector / VS Code MCP 管理：服务器状态与热重连、工具级审批与启停矩阵、Prompt 白名单与模板工作台。"
      >
        <Button type="button" variant="outline" size="sm" disabled={s.busyKey !== null} onClick={() => void s.load()}>
          <RefreshCw className="size-3.5" />
          刷新服务器状态
        </Button>
      </SettingsHeading>
      {s.error && !s.servers ? <Notice ok={false}>MCP 管理服务读取失败：{s.error}</Notice> : null}
      {!s.servers && !s.error ? <Skeleton className="h-48 rounded-xl" /> : null}
      <McpAdminBody s={s} cb={cb} />
    </div>
  );
}
