import type { PluginInfo } from '../../types';

export type PluginAction = 'enable' | 'disable' | 'reload' | 'uninstall';
export type PluginTone = 'running' | 'stopped' | 'error';

export const isPluginRunning = (plugin: PluginInfo) => plugin.state === 'started' || plugin.state === 'loaded';

/** 状态文案与既有 Badge 口径保持一致：运行中 / 出错 / 已停止。 */
export function pluginStatus(plugin: PluginInfo): { label: '运行中' | '已停止' | '出错'; tone: PluginTone } {
  const running = isPluginRunning(plugin);
  const label = running ? '运行中' : plugin.state === 'error' ? '出错' : '已停止';
  const tone: PluginTone = plugin.error || plugin.state === 'error' ? 'error' : running ? 'running' : 'stopped';
  return { label, tone };
}

/** 首字铭牌：取首个字符（支持多字节字符），拉丁字母转大写，空名回退「扩」。 */
export function pluginInitial(name: string): string {
  const first = Array.from(name.trim())[0];
  return (first ?? '扩').toUpperCase();
}

export function pluginNeedsAttention(plugin: PluginInfo): boolean {
  return plugin.state === 'error' || !!plugin.error;
}
