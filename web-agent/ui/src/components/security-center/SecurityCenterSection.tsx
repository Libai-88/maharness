import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { securityCenterApi } from '../../security-api';
import type { SecurityCenter } from '../../security-types';
import SettingsSecuritySection from '../SettingsSecuritySection';
import WorkspacePermissions from '../WorkspacePermissions';
import { Notice, SettingsHeading } from '../settings-common';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import AuditLogCard from './AuditLogCard';
import McpPermissionCard from './McpPermissionCard';
import PermissionOverview from './PermissionOverview';
import PluginsPermissionCard from './PluginsPermissionCard';
import PolicyAndNetworkCard from './PolicyAndNetworkCard';
import SkillSecuritySection from '../skill-security/SkillSecuritySection';
import SecretsCard from './SecretsCard';
import SecretUsageCard from './SecretUsageCard';
import AuditRetentionCard from './AuditRetentionCard';
import ExecutionSandboxCard from './ExecutionSandboxCard';
import ToolsPermissionCard from './ToolsPermissionCard';

function CenterBody({ center, onRefresh }: { center: SecurityCenter; onRefresh: () => Promise<void> }) {
  return (
    <>
      <PermissionOverview center={center} />
      <ExecutionSandboxCard />
      <WorkspacePermissions />
      <PolicyAndNetworkCard rules={center.rules} />
      <ToolsPermissionCard tools={center.tools} />
      <PluginsPermissionCard plugins={center.plugins} />
      <McpPermissionCard mcp={center.mcp} />
      <SecretsCard inventory={center.secrets} onChanged={onRefresh} />
      <SecretUsageCard />
      <SkillSecuritySection />
      <AuditRetentionCard />
      <AuditLogCard stats={center.audit} />
    </>
  );
}

export default function SecurityCenterSection() {
  const [center, setCenter] = useState<SecurityCenter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    try {
      setCenter(await securityCenterApi.get());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (initial) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load(true);
  }, [load]);
  return (
    <div className="settings-advanced flex flex-col gap-5">
      <SettingsHeading
        index="07"
        title="权限与审计"
        description="工具、插件、密钥、MCP 与网络/审批策略统一在一屏核对；密钥生命周期与授权审计可追溯、可导出。"
      >
        <Button variant="outline" size="sm" onClick={() => void load(false)} disabled={loading}>
          <ShieldCheck />
          刷新权限快照
        </Button>
      </SettingsHeading>
      <SettingsSecuritySection />
      {error && !center ? (
        <Notice ok={false}>
          权限中心读取失败：{error}
          <Button variant="outline" size="sm" className="ml-2" onClick={() => void load(true)}>
            重试
          </Button>
        </Notice>
      ) : null}
      {!center && loading ? <Skeleton className="h-48 rounded-xl" /> : null}
      {center ? <CenterBody center={center} onRefresh={() => load(false)} /> : null}
    </div>
  );
}
