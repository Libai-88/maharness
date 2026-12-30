/**
 * open-ecosystem-actions.ts —— 开放生态卡片的控制器逻辑（与 JSX 解耦，可直接单测）
 */
import { claudeImportApi, type ClaudeScanPayload, pluginPackagesApi, type PackageReviewPreview } from '../../open-ecosystem-api';

export interface PackageControllerState {
  setSource: (v: string) => void;
  setPreview: (p: PackageReviewPreview | null) => void;
  setAllowRisk: (v: boolean) => void;
  setInstalled: (list: Awaited<ReturnType<typeof pluginPackagesApi.presets>>['packages']) => void;
  setNetStatus: (s: string) => void;
}

export interface ClaudeControllerState {
  workspace: string;
  scan: ClaudeScanPayload | null;
  setScan: (s: ClaudeScanPayload | null) => void;
  setImportNote: (s: string) => void;
  setHookOutput: (s: string) => void;
}

export async function previewPackageFlow(source: string, registryUrl: string, s: PackageControllerState): Promise<void> {
  s.setPreview(null);
  const res = await pluginPackagesApi.preview({ source, registryUrl });
  s.setPreview(res.preview);
  s.setAllowRisk(false);
}

export async function installPackageFlow(
  previewId: string,
  allowRisk: boolean,
  s: PackageControllerState,
  onInstalled?: () => void,
): Promise<boolean> {
  const res = await pluginPackagesApi.install({ previewId, allowHighRisk: allowRisk });
  s.setPreview(null);
  s.setSource('');
  s.setInstalled((await pluginPackagesApi.presets()).packages || []);
  onInstalled?.();
  return res.ok;
}

export async function checkMirrorFlow(registryUrl: string, setNetStatus: (s: string) => void): Promise<string> {
  const r = await pluginPackagesApi.registryCheck(registryUrl);
  const text = r.ok ? `镜像连通正常（${r.latencyMs}ms）：${r.registryUrl}` : `镜像不可用：${r.error || '连接失败'}`;
  setNetStatus(text);
  return text;
}

export async function previewClaudeFlow(
  workspace: string,
  setScan: (s: ClaudeScanPayload | null) => void,
  setImportNote: (s: string) => void,
): Promise<ClaudeScanPayload> {
  const res = await claudeImportApi.preview(workspace.trim());
  setScan(res.scan);
  setImportNote('');
  return res.scan;
}

export async function importClaudeFlow(workspace: string, s: ClaudeControllerState): Promise<string> {
  const res = await claudeImportApi.importAssets({ workspace });
  s.setScan(res.scan);
  const note = `已导入 ${res.result.agentsImported.length} 个子代理（默认停用）与 ${res.result.commandsImported.length} 个命令；源哈希未变：${res.result.sourceHashesUnchanged ? '是' : '否'}`;
  s.setImportNote(note);
  return note;
}

export async function approveHookFlow(workspace: string, hookId: string, setScan: (s: ClaudeScanPayload | null) => void): Promise<void> {
  await claudeImportApi.approveHook(workspace, hookId);
  setScan((await claudeImportApi.preview(workspace)).scan);
}

export async function runHookFlow(workspace: string, hookId: string, setHookOutput: (s: string) => void): Promise<string> {
  try {
    const r = await claudeImportApi.runHook(workspace, hookId);
    const text = `[exit=${r.exitCode} sandbox=${r.sandboxLevel}] ${r.stdout}`;
    setHookOutput(text);
    return text;
  } catch (err) {
    const text = `沙箱运行被拒绝：${err instanceof Error ? err.message : String(err)}`;
    setHookOutput(text);
    return text;
  }
}
