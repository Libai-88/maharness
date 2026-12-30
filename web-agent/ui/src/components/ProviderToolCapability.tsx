import { Badge } from '@/components/ui/badge';
import type { ProviderInfo } from '../types';

function formatMeasured(value?: boolean): string {
  if (value === true) return '已支持';
  if (value === false) return '未通过';
  return '未探测';
}

/** 扩展探测徽标：严格区分已实测支持 / 已实测不支持 / 未探测，绝不把 unknown 显示成支持。 */
export function ToolCapabilityBadge({ provider: p }: { provider: ProviderInfo }) {
  const streaming = p.toolCheck?.streamingToolCalls;
  const parallel = p.toolCheck?.parallelToolCalls;
  return (
    <>
      <Badge
        variant={p.toolCheck?.status === 'confirmed' ? 'secondary' : 'outline'}
        title="未验证时先按目录推断 / Provider 声明放行；检测未确认会立即关闭该默认模型的工具面。"
      >
        默认模型工具能力：
        {p.toolCheck?.status === 'confirmed' ? '已确认' : p.toolCheck?.status === 'not_confirmed' ? '检测未确认' : '未验证'}
      </Badge>
      <Badge
        variant={streaming === true ? 'secondary' : 'outline'}
        title="来自流式 SSE 工具调用真实往返重组验证；未探测（含探测时传输失败）不视为支持。"
        aria-label={`流式工具实测：${formatMeasured(streaming)}`}
      >
        流式工具实测：{formatMeasured(streaming)}
      </Badge>
      <Badge
        variant={parallel === true ? 'secondary' : 'outline'}
        title="来自同一轮要求同时调用两个独立工具的并行工具真实探测；未探测（含探测时传输失败）不视为支持。"
        aria-label={`并行工具实测：${formatMeasured(parallel)}`}
      >
        并行工具实测：{formatMeasured(parallel)}
      </Badge>
    </>
  );
}

export function ToolCapabilityDetails({ provider: p }: { provider: ProviderInfo }) {
  return (
    <>
      {p.toolCheck?.reason && <p className="text-sm text-muted-foreground">{p.toolCheck.reason}</p>}
      {p.toolCheck?.status !== 'confirmed' && p.toolCheck?.status !== 'not_confirmed' && (
        <p className="text-sm text-muted-foreground">默认模型尚未检测：当前按目录推断 / Provider 声明放行，检测未确认会关闭其工具面。</p>
      )}
      <p className="text-xs text-muted-foreground">
        流式工具 /
        并行工具徽标来自「检测工具能力」触发的额外真实请求（流式分片重组与双工具同轮调用验证）；显示「未探测」表示尚未实测或当次网络传输失败（保留上次实测值），不代表支持。
      </p>
    </>
  );
}
