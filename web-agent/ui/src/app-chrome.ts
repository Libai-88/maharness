/**
 * ui/src/app-chrome.ts —— 会话头部/状态区用的展示标签
 *
 * 从 App 拆出：插件运行数、模式、模型标签都是纯派生值，
 * 放在入口文件里只会让 App 的行数继续膨胀。
 */
import type { ModelInfo, PluginInfo, Session } from './types';

export function sessionChrome(
  plugins: PluginInfo[],
  session: Session | undefined,
  models: ModelInfo[],
  selection: { provider: string; model: string } | null,
) {
  const pluginRunning = plugins.filter((plugin) => plugin.state === 'started').length;
  const modeLabel = session?.mode === 'plan' ? '计划模式' : session?.mode === 'goal' ? '目标模式' : '普通模式';
  const selectedModel = selection ? models.find((model) => model.id === `${selection.provider}@${selection.model}`) : undefined;
  const modelLabel = selectedModel
    ? `${selectedModel.label} · ${selectedModel.model}`
    : selection?.model
      ? `${selection.provider} · ${selection.model}`
      : '';
  const modelTag = selectedModel?.model ?? selection?.model ?? '';
  return { pluginRunning, modeLabel, modelLabel, modelTag };
}
