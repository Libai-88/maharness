import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SettingsHeading } from '../settings-common';
import CacheDiagnosticsCard from './CacheDiagnosticsCard';
import CostBudgetCard from './CostBudgetCard';
import OtelConfigCard from './OtelConfigCard';
import PluginOpsCard from './PluginOpsCard';
import ProviderRateLimitCard from './ProviderRateLimitCard';
import SubagentCostCard from './SubagentCostCard';
import ToolProfilesCard from './ToolProfilesCard';

export default function ObservabilitySection() {
  const [refreshToken, setRefreshToken] = useState(0);
  return (
    <div className="flex flex-col gap-5">
      <SettingsHeading
        index="08"
        title="观测与成本"
        description="对标 OpenTelemetry / LangSmith / LiteLLM / systemd：工具画像与热启停、OTLP 生产级采样与背压导出、预算阈值告警与归因 CSV、缓存失效诊断与插件崩溃自愈监督。"
      >
        <Button type="button" variant="outline" size="sm" onClick={() => setRefreshToken((n) => n + 1)}>
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          刷新观测数据
        </Button>
      </SettingsHeading>
      <div className="grid gap-4 xl:grid-cols-2">
        <ToolProfilesCard refreshToken={refreshToken} />
        <OtelConfigCard refreshToken={refreshToken} />
        <CostBudgetCard refreshToken={refreshToken} />
        <CacheDiagnosticsCard refreshToken={refreshToken} />
        <ProviderRateLimitCard refreshToken={refreshToken} />
        <SubagentCostCard refreshToken={refreshToken} />
        <div className="xl:col-span-2">
          <PluginOpsCard refreshToken={refreshToken} />
        </div>
      </div>
    </div>
  );
}
