import { ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { securityCenterApi } from '../../security-api';
import type { SecretInventory } from '../../security-types';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import ProviderCredentialsList from './ProviderCredentialsList';
import VaultEntryRow from './VaultEntryRow';

type SecretsHandlers = {
  vault: SecretInventory['vault'] | undefined;
  onRotate: (ref: string, value: string) => Promise<void>;
  onRevoke: (ref: string) => Promise<void>;
};

function VaultList({ vault, onRotate, onRevoke }: SecretsHandlers) {
  if (!vault) return <p className="text-sm text-muted-foreground">正在读取密钥保管库…</p>;
  if (!vault.available) {
    return (
      <Alert variant="destructive">
        <ShieldAlert />
        <AlertTitle>密钥保管库不可用</AlertTitle>
        <AlertDescription>{vault.error || '本机主密钥未就绪，无法读取或管理保管库引用。'}</AlertDescription>
      </Alert>
    );
  }
  if (!vault.entries.length) {
    return (
      <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-sm text-muted-foreground">
        保管库中还没有密钥引用。Agent 通过「请求密钥」卡片提交的密钥只以引用与掩码出现在这里，可在此轮换或吊销。
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-2" aria-label="密钥保管库条目">
      {vault.entries.map((entry) => (
        <VaultEntryRow key={entry.ref} entry={entry} onRotate={onRotate} onRevoke={onRevoke} />
      ))}
    </ul>
  );
}

export default function SecretsCard({ inventory, onChanged }: { inventory: SecretInventory | undefined; onChanged: () => Promise<void> }) {
  const rotate = async (ref: string, value: string) => {
    try {
      const result = await securityCenterApi.rotateVault(ref, value);
      toast.success(`已轮换 ${ref}（v${result.entry.version}）`);
      await onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      throw error;
    }
  };
  const revoke = async (ref: string) => {
    try {
      await securityCenterApi.revokeVault(ref);
      toast.success(`已吊销密钥引用 ${ref}`);
      await onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      throw error;
    }
  };
  const providers = inventory?.providerCredentials ?? [];
  const vault = inventory?.vault;
  return (
    <Card className="settings-card" id="security-secrets" data-testid="security-secrets">
      <CardHeader>
        <p className="settings-form-kicker">密钥与凭据</p>
        <CardTitle>密钥清单与轮换 / 吊销</CardTitle>
        <CardDescription>
          统一展示 Provider API Key 与交互卡片保管库引用（仅掩码与版本元数据，绝不下发明文或密文）。Provider Key
          请在「模型」页轮换；模型配置的新增、更新、轮换与删除都会写入授权审计。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">Provider API Key（{providers.length}）</h3>
          <ProviderCredentialsList items={providers} />
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            本机加密保管库（{vault?.entries?.length ?? 0} 个引用 · {vault?.available ? '主密钥就绪' : '不可用'}）
          </h3>
          <VaultList vault={vault} onRotate={rotate} onRevoke={revoke} />
        </div>
      </CardContent>
    </Card>
  );
}
