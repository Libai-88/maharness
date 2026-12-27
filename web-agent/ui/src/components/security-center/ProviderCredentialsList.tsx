import type { ProviderCredentialView } from '../../security-types';
import { Badge } from '@/components/ui/badge';
import { formatTime } from './format';

function CredentialRow({ item }: { item: ProviderCredentialView }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/50 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{item.label}</span>
          <span className="font-mono text-xs text-muted-foreground">{item.id}</span>
          <Badge variant="outline">{item.protocol}</Badge>
          {item.enabled ? <Badge variant="secondary">已启用</Badge> : <Badge variant="outline">已停用</Badge>}
          {item.keyBroken ? (
            <Badge variant="destructive">{item.keyBrokenReason === 'no-master-key' ? '缺少主密钥' : '密钥不可解'}</Badge>
          ) : null}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          掩码 {item.hasKey ? item.apiKeyMasked : '未配置 Key'} · 更新 {formatTime(item.updatedAt)}
        </p>
      </div>
    </li>
  );
}

export default function ProviderCredentialsList({ items }: { items: ProviderCredentialView[] }) {
  if (!items.length) {
    return <p className="text-sm text-muted-foreground">尚未配置 Provider。API Key 在「模型」页保存时会自动加密并记入审计。</p>;
  }
  return (
    <ul className="flex flex-col gap-2" aria-label="Provider 凭据清单">
      {items.map((item) => (
        <CredentialRow key={item.id} item={item} />
      ))}
    </ul>
  );
}
