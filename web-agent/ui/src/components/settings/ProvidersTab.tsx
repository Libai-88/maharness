// ui/src/components/settings/ProvidersTab.tsx —— 「模型」页签：Provider、备用线路与本地引擎。
import type { ProviderInfo } from '../../types';
import ProvidersSection from '../SettingsProviders';
import LocalEnginesSection from './LocalEnginesSection';
import RoutingSection from './RoutingSection';

export default function ProvidersTab({ providers, onChanged }: { providers: ProviderInfo[]; onChanged: () => void }) {
  return (
    <>
      <ProvidersSection providers={providers} onChanged={onChanged} />
      <RoutingSection providers={providers} />
      <LocalEnginesSection />
    </>
  );
}
