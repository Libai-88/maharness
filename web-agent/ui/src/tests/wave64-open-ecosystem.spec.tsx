import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClaudeScanPayload, PackageReviewPreview } from '../open-ecosystem-api';
import type { CommandDeps } from '../app-commands';

const mockPresets = vi.fn();
const mockRegistryCheck = vi.fn();
const mockPkgPreview = vi.fn();
const mockPkgInstall = vi.fn();
const mockClaudePreview = vi.fn();
const mockClaudeImport = vi.fn();
const mockApproveHook = vi.fn();
const mockRunHook = vi.fn();
const mockExec = vi.fn();

vi.mock('../open-ecosystem-api', () => ({
  pluginPackagesApi: {
    presets: (...args: unknown[]) => mockPresets(...args),
    registryCheck: (...args: unknown[]) => mockRegistryCheck(...args),
    preview: (...args: unknown[]) => mockPkgPreview(...args),
    install: (...args: unknown[]) => mockPkgInstall(...args),
  },
  claudeImportApi: {
    preview: (...args: unknown[]) => mockClaudePreview(...args),
    importAssets: (...args: unknown[]) => mockClaudeImport(...args),
    approveHook: (...args: unknown[]) => mockApproveHook(...args),
    runHook: (...args: unknown[]) => mockRunHook(...args),
  },
}));

vi.mock('../api', () => ({
  commandsApi: { exec: (...args: unknown[]) => mockExec(...args) },
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import PluginPackageInstall from '../components/plugins/PluginPackageInstall';
import ClaudeImportCard from '../components/plugins/ClaudeImportCard';
import { runSlashCommand } from '../app-commands';

const samplePreview: PackageReviewPreview = {
  previewId: '11111111-1111-4111-8111-111111111111',
  sourceKind: 'tgz',
  sourceSpec: '/tmp/demo.tgz',
  version: '1.0.0',
  integrity: 'sha512-x',
  tarballSha256: 'a',
  pluginDirRel: '.',
  pluginSha256: 'b',
  packageSha256: 'c',
  pluginId: 'demo-pkg',
  name: 'demo-pkg',
  versionInManifest: '1.0.0',
  permissions: ['capabilities.tool:demo_tool'],
  addedPermissions: ['capabilities.tool:demo_tool'],
  removedPermissions: [],
  riskScore: 45,
  riskSeverity: 'high',
  riskFindings: [],
  lifecycleScripts: [{ name: 'postinstall', command: 'node evil.js' }],
  dependencies: [],
  runtimeReviewIssues: [],
  blockingErrors: [],
  warnings: [],
  createdAt: Date.now(),
} as unknown as PackageReviewPreview;

const sampleScan: ClaudeScanPayload = {
  workspace: '/ws',
  agents: [
    {
      slug: 'reviewer',
      name: 'Reviewer',
      description: '',
      tools: ['Read'],
      model: 'sonnet',
      body: '',
      sourceRel: '.claude/agents/reviewer.md',
      sha256: 'h',
      syncState: 'added',
    },
  ],
  commands: [],
  hooks: [
    {
      id: 'PreToolUse:abc',
      event: 'PreToolUse',
      matcher: 'Bash',
      command: 'echo hi',
      sha256: 'abc',
      externalShell: true,
      autoExecute: false,
      approved: false,
    },
  ],
  settingsWarnings: [],
} as unknown as ClaudeScanPayload;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Wave 6.4 开放生态前端卡片', () => {
  it('插件包预检展示权限差异与生命周期脚本警告，高风险未勾选时禁止安装，勾选后可安装', async () => {
    mockPresets.mockResolvedValue({
      defaultRegistry: 'https://registry.npmmirror.com',
      presets: [{ label: 'npmmirror', url: 'https://registry.npmmirror.com' }],
      packages: [],
    });
    mockPkgPreview.mockResolvedValue({ ok: true, preview: samplePreview });
    mockPkgInstall.mockResolvedValue({ ok: true, pluginId: 'demo-pkg', version: '1.0.0', scriptsExecuted: false });

    render(<PluginPackageInstall />);
    await waitFor(() => expect(mockPresets).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('插件包来源'), { target: { value: '/tmp/demo.tgz' } });
    fireEvent.click(screen.getByText('下载与预检'));

    await waitFor(() => expect(screen.getByTestId('lifecycle-warning')).toBeTruthy());
    expect(screen.getByTestId('lifecycle-warning').textContent).toContain('0 执行');
    expect(screen.getByText('+ capabilities.tool:demo_tool')).toBeTruthy();

    const installBtn = screen.getByRole('button', { name: /确认安装 demo-pkg/ }) as HTMLButtonElement;
    expect(installBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole('checkbox'));
    expect(installBtn.disabled).toBe(false);
    fireEvent.click(installBtn);
    await waitFor(() => expect(mockPkgInstall).toHaveBeenCalledWith({ previewId: samplePreview.previewId, allowHighRisk: true }));
  });

  it('Claude 导入卡片扫描展示 hook 默认 0 执行提示，显式批准与导入后展示默认停用说明', async () => {
    mockClaudePreview.mockResolvedValue({ ok: true, scan: sampleScan, importedAgents: [] });
    mockApproveHook.mockResolvedValue({ ok: true });
    mockClaudeImport.mockResolvedValue({
      ok: true,
      result: {
        agentsImported: ['reviewer'],
        commandsImported: ['review-pr'],
        personaIds: ['claude-agent-reviewer'],
        sourceHashesUnchanged: true,
      },
      scan: sampleScan,
    });

    render(<ClaudeImportCard />);
    fireEvent.change(screen.getByLabelText('Claude 工作区路径'), { target: { value: '/ws' } });
    fireEvent.click(screen.getByText('扫描预览'));

    await waitFor(() => expect(screen.getByTestId('claude-hooks-list')).toBeTruthy());
    expect(screen.getByTestId('claude-hooks-list').textContent).toContain('0 执行');

    fireEvent.click(screen.getByText('显式批准'));
    await waitFor(() => expect(mockApproveHook).toHaveBeenCalledWith('/ws', 'PreToolUse:abc'));

    fireEvent.click(screen.getByText('导入全部 agents 与 commands'));
    await waitFor(() => expect(screen.getByTestId('claude-import-note')).toBeTruthy());
    expect(screen.getByTestId('claude-import-note').textContent).toContain('默认停用');
    expect(screen.getByTestId('claude-import-note').textContent).toContain('源哈希未变：是');
  });

  it('runSlashCommand 收到 send_prompt action 时调用 sendText 发送给模型而非弹系统消息', async () => {
    mockExec.mockResolvedValue({ ok: true, type: 'action', data: { action: 'send_prompt', text: '请审查 PR 42' } });
    const messages: unknown[] = [];
    const sendText = vi.fn().mockResolvedValue(undefined);
    const deps: CommandDeps = {
      activeId: 's1',
      setMessages: (fn) => fn(messages as never),
      setSessions: (fn) => fn([]),
      setSel: () => undefined,
      createSession: async () => ({}),
      resetSessionView: () => undefined,
      sendText,
    };
    await runSlashCommand('/review-pr 42', 's1', deps);
    expect(sendText).toHaveBeenCalledWith('请审查 PR 42');
    expect(messages).toEqual([]);
  });
});
