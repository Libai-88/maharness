export type SettingTab = 'general' | 'providers' | 'context' | 'routing' | 'personas' | 'rules' | 'skills' | 'advanced';

export interface SettingsNavItem {
  key: SettingTab;
  label: string;
}
