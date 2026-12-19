export type SettingTab = 'general' | 'providers' | 'context' | 'rules' | 'advanced';

export interface SettingsNavItem {
  key: SettingTab;
  label: string;
}
