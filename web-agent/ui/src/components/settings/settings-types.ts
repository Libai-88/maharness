export type SettingTab = 'general' | 'providers' | 'context' | 'memory' | 'rules' | 'advanced';

export interface SettingsNavItem {
  key: SettingTab;
  label: string;
}
