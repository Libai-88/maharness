import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { observabilityApi } from '../../observability-api';
import type { ToolProfileItem } from '../../observability-types';
import { Notice } from '../settings-common';

function ProfileRow({ item, busy, onToggle }: { item: ToolProfileItem; busy: boolean; onToggle: (item: ToolProfileItem) => void }) {
  return (
    <tr className="border-b border-border/50 last:border-0">
      <td className="py-2 pr-2 font-mono text-xs font-medium">
        {item.name}
        {item.pluginId ? <span className="ml-1 text-muted-foreground">({item.pluginId})</span> : null}
      </td>
      <td className="px-2 py-2 text-xs tabular-nums">{item.calls}</td>
      <td className="px-2 py-2 text-xs tabular-nums">
        <Badge variant={item.failureRatePct >= 20 ? 'destructive' : 'outline'}>{item.failureRatePct}%</Badge>
      </td>
      <td className="px-2 py-2 text-xs tabular-nums">{item.p95Ms}ms</td>
      <td className="px-2 py-2 text-xs tabular-nums">${item.costUsd.toFixed(4)}</td>
      <td className="py-2 pl-2 text-right">
        <Button
          type="button"
          size="sm"
          variant={item.disabled ? 'secondary' : 'outline'}
          aria-pressed={item.disabled}
          disabled={busy}
          onClick={() => onToggle(item)}
        >
          {item.disabled ? '已禁用 · 恢复' : '禁用'}
        </Button>
      </td>
    </tr>
  );
}

function ProfilesTable({ shown, busy, onToggle }: { shown: ToolProfileItem[]; busy: boolean; onToggle: (item: ToolProfileItem) => void }) {
  return (
    <>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动工具画像表需要键盘聚焦才能横向/纵向滚动 */}
      <section className="max-h-80 overflow-auto" aria-label="工具画像列表滚动区" tabIndex={0}>
        <table className="w-full min-w-[520px] text-left">
          <thead className="sticky top-0 bg-card text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-2 pr-2 font-medium">
                工具
              </th>
              <th scope="col" className="px-2 py-2 font-medium">
                调用
              </th>
              <th scope="col" className="px-2 py-2 font-medium">
                失败率
              </th>
              <th scope="col" className="px-2 py-2 font-medium">
                P95
              </th>
              <th scope="col" className="px-2 py-2 font-medium">
                成本
              </th>
              <th scope="col" className="py-2 pl-2 text-right font-medium">
                状态
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((item) => (
              <ProfileRow key={item.name} item={item} busy={busy} onToggle={onToggle} />
            ))}
          </tbody>
        </table>
        {!shown.length ? <p className="py-4 text-center text-xs text-muted-foreground">暂无匹配的工具调用记录</p> : null}
      </section>
    </>
  );
}

export default function ToolProfilesCard({ refreshToken }: { refreshToken: number }) {
  const [profiles, setProfiles] = useState<ToolProfileItem[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await observabilityApi.toolProfiles();
      setProfiles(Array.isArray(res.profiles) ? res.profiles : []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const toggle = async (item: ToolProfileItem) => {
    if (busy) return;
    setBusy(true);
    try {
      const disabledNames = new Set(profiles.filter((p) => p.disabled).map((p) => p.name));
      if (item.disabled) disabledNames.delete(item.name);
      else disabledNames.add(item.name);
      await observabilityApi.setDisabledTools([...disabledNames]);
      toast.success(item.disabled ? `已恢复工具「${item.name}」` : `已禁用工具「${item.name}」，下一轮运行立即生效`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const shown = profiles.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Card className="settings-card" data-testid="tool-profiles-card">
      <CardHeader>
        <CardTitle>工具画像与运行期启停</CardTitle>
        <CardDescription>
          对标 LangSmith 工具监控：按真实调用统计失败率、P95 延迟与成本；禁用热生效，回放/历史保护工具不可禁用。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error ? <Notice ok={false}>工具画像读取失败：{error}</Notice> : null}
        <Input aria-label="搜索工具画像" placeholder="按工具名过滤…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <ProfilesTable shown={shown} busy={busy} onToggle={(target) => void toggle(target)} />
      </CardContent>
    </Card>
  );
}
