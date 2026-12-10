import { Badge } from '@/components/ui/badge';
import type { ProviderInfo } from '../types';

export function ToolCapabilityBadge({ provider: p }: { provider: ProviderInfo }) {
  return (
    <Badge
      variant={p.toolCheck?.status === 'confirmed' ? 'secondary' : 'outline'}
      title="未验证时先按目录推断 / Provider 声明放行；检测未确认会立即关闭该默认模型的工具面。"
    >
      默认模型工具能力：
      {p.toolCheck?.status === 'confirmed' ? '已确认' : p.toolCheck?.status === 'not_confirmed' ? '检测未确认' : '未验证'}
    </Badge>
  );
}

export function ToolCapabilityDetails({ provider: p }: { provider: ProviderInfo }) {
  return (
    <>
      {p.toolCheck?.reason && <p className="text-sm text-muted-foreground">{p.toolCheck.reason}</p>}
      {p.toolCheck?.status !== 'confirmed' && p.toolCheck?.status !== 'not_confirmed' && (
        <p className="text-sm text-muted-foreground">默认模型尚未检测：当前按目录推断 / Provider 声明放行，检测未确认会关闭其工具面。</p>
      )}
    </>
  );
}
