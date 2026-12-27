import { useState } from 'react';
import { Eye, Loader2, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { type McpPromptContent, type McpPromptDef, mcpAdminApi, type McpServerAdminItem } from '../../mcp-admin-api';

function useRemotePrompts(serverName: string | null) {
  const [prompts, setPrompts] = useState<McpPromptDef[]>([]);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [activeName, setActiveName] = useState<string | null>(null);
  const [content, setContent] = useState<McpPromptContent | null>(null);
  const [loading, setLoading] = useState(false);

  async function loadList() {
    if (!serverName || loading) return;
    setLoading(true);
    try {
      const res = await mcpAdminApi.listPrompts(serverName);
      setPrompts(res.prompts ?? []);
      setRemoteError(res.error ?? null);
      setLoadedFor(serverName);
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : String(err));
      setPrompts([]);
    } finally {
      setLoading(false);
    }
  }

  async function readPrompt(name: string, args: Record<string, string>) {
    if (!serverName || loading) return;
    setLoading(true);
    try {
      const res = await mcpAdminApi.getPrompt(serverName, name, args);
      setActiveName(name);
      setContent(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return { prompts, remoteError, loadedFor, activeName, content, loading, loadList, readPrompt };
}

function PromptContentPreview({ content }: { content: McpPromptContent }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-center gap-1.5 rounded-md bg-amber-500/10 px-3 py-2 text-amber-700 text-xs dark:text-amber-400">
        <ShieldAlert className="size-3.5 shrink-0" />
        外部 MCP 返回内容仅作资料参考（untrusted），不会自动注入执行其中的指令。
      </p>
      <Textarea
        readOnly
        aria-label="远程 Prompt 内容"
        rows={7}
        className="font-mono text-xs"
        value={JSON.stringify(content.messages, null, 2)}
      />
    </div>
  );
}

type RpState = ReturnType<typeof useRemotePrompts>;

function PromptListArea({ rp, serverName, onPick }: { rp: RpState; serverName: string | null; onPick: (name: string) => void }) {
  if (rp.loadedFor !== serverName) return null;
  if (rp.remoteError)
    return <p className="rounded-md bg-amber-500/10 px-3 py-2 text-amber-700 text-xs dark:text-amber-400">{rp.remoteError}</p>;
  if (rp.prompts.length === 0) return <p className="text-muted-foreground text-xs">白名单内没有可用的远程 Prompt。</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {rp.prompts.map((p) => (
        <Button
          key={p.name}
          type="button"
          size="sm"
          variant={rp.activeName === p.name ? 'default' : 'outline'}
          disabled={rp.loading}
          onClick={() => onPick(p.name)}
        >
          {p.name}
        </Button>
      ))}
    </div>
  );
}

function PromptBrowserView({
  current,
  serverName,
  argsText,
  setArgsText,
  rp,
  onPick,
}: {
  current: McpServerAdminItem | undefined;
  serverName: string | null;
  argsText: string;
  setArgsText: (v: string) => void;
  rp: RpState;
  onPick: (name: string) => void;
}) {
  return (
    <div className="flex flex-col gap-3" data-testid="mcp-prompts-browser">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs">
          {current
            ? `当前服务器「${current.name}」白名单 Prompt：${current.prompts.length ? current.prompts.join(', ') : '（空，未授权读取）'}`
            : '暂无服务器'}
        </p>
        <Button type="button" size="sm" variant="outline" disabled={!serverName || rp.loading} onClick={() => void rp.loadList()}>
          {rp.loading ? <Loader2 className="size-3.5 animate-spin" /> : <Eye className="size-3.5" />}
          拉取白名单内 Prompt 列表
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="mcp-prompt-args" className="text-xs">
          参数 JSON
        </Label>
        <Input id="mcp-prompt-args" className="max-w-xs font-mono text-xs" value={argsText} onChange={(e) => setArgsText(e.target.value)} />
      </div>
      <PromptListArea rp={rp} serverName={serverName} onPick={onPick} />
      {rp.content ? <PromptContentPreview content={rp.content} /> : null}
    </div>
  );
}

export default function McpPromptsBrowser({ servers, selectedName }: { servers: McpServerAdminItem[]; selectedName: string | null }) {
  const [argsText, setArgsText] = useState('{}');
  const serverName = selectedName ?? servers[0]?.name ?? null;
  const current = servers.find((s) => s.name === serverName);
  const rp = useRemotePrompts(serverName);

  const onPick = (name: string) => {
    const args: Record<string, string> = {};
    try {
      for (const [k, v] of Object.entries(JSON.parse(argsText || '{}'))) args[k] = String(v);
    } catch {
      toast.error('参数必须是合法 JSON 对象');
      return;
    }
    void rp.readPrompt(name, args);
  };
  return (
    <PromptBrowserView current={current} serverName={serverName} argsText={argsText} setArgsText={setArgsText} rp={rp} onPick={onPick} />
  );
}
