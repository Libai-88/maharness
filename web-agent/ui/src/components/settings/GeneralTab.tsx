import type { Brand, Theme } from '../../app-shell';
import DocumentSettings from '../DocumentSettings';
import GettingStarted from '../GettingStarted';
import type { ProviderInfo } from '../../types';
import { SettingsHeading } from '../settings-common';
import GeneralSection from './GeneralSection';

export function GeneralTab({
  providers,
  onModels,
  onChanged,
  onStart,
  theme,
  onThemeChange,
  brand,
  onBrandChange,
}: {
  providers: ProviderInfo[];
  onModels: () => void;
  onChanged: () => void;
  onStart?: () => void;
  theme: Theme;
  onThemeChange: (t: Theme) => void;
  brand: Brand;
  onBrandChange: (b: Brand) => void;
}) {
  return (
    <>
      <SettingsHeading index="01" title="通用" description="外观、对话偏好与工作区状态。" />
      <GettingStarted providers={providers} onModels={onModels} onChanged={onChanged} onStart={onStart} />
      <DocumentSettings />
      <GeneralSection theme={theme} onThemeChange={onThemeChange} brand={brand} onBrandChange={onBrandChange} />
    </>
  );
}
