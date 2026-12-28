import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import LspServersPanel from '../components/code-intel/LspServersPanel';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  presets: vi.fn(),
  test: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../lsp-servers-api', () => ({ lspServersApi: mocks }));

const tsServer = { name: 'ts', command: 'typescript-language-server', args: ['--stdio'], extensions: ['.ts', '.tsx'] };

const presets = [
  {
    id: 'typescript',
    label: 'TypeScript / JavaScript',
    command: 'typescript-language-server',
    args: ['--stdio'],
    extensions: ['.ts', '.tsx'],
    installHint: 'npm i -g typescript-language-server',
  },
  {
    id: 'python',
    label: 'Python (pyright)',
    command: 'pyright-langserver',
    args: ['--stdio'],
    extensions: ['.py', '.pyi'],
    installHint: 'npm i -g pyright',
  },
  { id: 'rust', label: 'Rust (rust-analyzer)', command: 'rust-analyzer', args: [], extensions: ['.rs'], installHint: 'rustup' },
  { id: 'cpp', label: 'C / C++ (clangd)', command: 'clangd', args: [], extensions: ['.c', '.cpp'], installHint: 'llvm' },
  { id: 'go', label: 'Go (gopls)', command: 'gopls', args: [], extensions: ['.go'], installHint: 'go install' },
];

function handshake(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    name: 'ts',
    command: 'typescript-language-server',
    durationMs: 88,
    checkedAt: 1,
    capabilities: ['hoverProvider', 'renameProvider'],
    serverInfo: { name: 'demo-lsp', version: '1.2.3' },
    resolvedPath: 'C:\\bin\\node.exe',
    ...overrides,
  };
}

describe('Wave 5.7 LSP 服务器配置面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue({ revision: 'r1', servers: [tsServer], count: 1, errors: [] });
    mocks.presets.mockResolvedValue({ presets });
    mocks.save.mockResolvedValue({ ok: true, revision: 'r2' });
    mocks.remove.mockResolvedValue({ ok: true, removed: 'ts', revision: 'r2' });
    mocks.test.mockResolvedValue(handshake());
  });
  afterEach(() => cleanup());

  it('加载列表与五个预设，点击预设生成草稿并保存新增服务器', async () => {
    render(<LspServersPanel />);
    await waitFor(() => expect(screen.getByTestId('lsp-row-ts')).toBeTruthy());
    for (const preset of presets) expect(screen.getByTestId(`lsp-preset-${preset.id}`).textContent).toContain(preset.label.split(' (')[0]);
    expect(screen.getByTestId('lsp-row-ts').textContent).toContain('typescript-language-server --stdio');

    fireEvent.click(screen.getByTestId('lsp-preset-python'));
    expect((screen.getByTestId('lsp-field-name') as HTMLInputElement).value).toBe('python');
    expect((screen.getByTestId('lsp-field-name') as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByTestId('lsp-field-command') as HTMLInputElement).value).toBe('pyright-langserver');
    expect((screen.getByTestId('lsp-field-args') as HTMLTextAreaElement).value).toBe('--stdio');
    expect((screen.getByTestId('lsp-field-extensions') as HTMLInputElement).value).toBe('.py, .pyi');

    mocks.list.mockResolvedValue({
      revision: 'r2',
      servers: [tsServer, { name: 'python', command: 'pyright-langserver', args: ['--stdio'], extensions: ['.py', '.pyi'] }],
      count: 2,
      errors: [],
    });
    fireEvent.click(screen.getByTestId('lsp-save'));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save).toHaveBeenCalledWith('r1', [
      tsServer,
      { name: 'python', command: 'pyright-langserver', args: ['--stdio'], extensions: ['.py', '.pyi'] },
    ]);
    await waitFor(() => expect(screen.getByTestId('lsp-row-python')).toBeTruthy());
    expect(toast.success).toHaveBeenCalled();
    expect(screen.queryByTestId('lsp-server-editor')).toBeNull();
  });

  it('草稿校验、真实握手诊断展示与保存冲突回显', async () => {
    render(<LspServersPanel />);
    await waitFor(() => expect(screen.getByTestId('lsp-row-ts')).toBeTruthy());
    fireEvent.click(screen.getByTestId('lsp-add-server'));
    fireEvent.click(screen.getByTestId('lsp-save'));
    expect(await screen.findByText(/请填写服务器名称/)).toBeTruthy();
    expect(mocks.save).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('lsp-field-name'), { target: { value: 'demo' } });
    fireEvent.change(screen.getByTestId('lsp-field-command'), { target: { value: 'node' } });
    fireEvent.change(screen.getByTestId('lsp-field-args'), { target: { value: '--stdio\nserver.js' } });
    fireEvent.change(screen.getByTestId('lsp-field-extensions'), { target: { value: 'ts, tsx' } });
    fireEvent.click(screen.getByTestId('lsp-test-draft'));
    await waitFor(() =>
      expect(mocks.test).toHaveBeenCalledWith({
        name: 'demo',
        server: { command: 'node', args: ['--stdio', 'server.js'], extensions: ['.ts', '.tsx'] },
      }),
    );
    const draftResult = await screen.findByTestId('lsp-draft-result');
    expect(draftResult.textContent).toContain('握手成功：demo-lsp 1.2.3');
    expect(draftResult.textContent).toContain('88ms');
    expect(draftResult.textContent).toContain('hoverProvider, renameProvider');
    expect(draftResult.textContent).toContain('C:\\bin\\node.exe');

    mocks.save.mockRejectedValueOnce(new Error('配置已被其他写入者修改，请重新读取后再保存'));
    fireEvent.click(screen.getByTestId('lsp-save'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(await screen.findByText(/配置已被其他写入者修改/)).toBeTruthy();
    expect(screen.getByTestId('lsp-server-editor')).toBeTruthy();
  });

  it('行内握手失败诊断、删除需确认并调用 DELETE', async () => {
    mocks.test.mockResolvedValueOnce(
      handshake({
        ok: false,
        error: 'spawn typescript-language-server ENOENT',
        resolvedPath: undefined,
        serverInfo: undefined,
        capabilities: [],
        durationMs: 12,
      }),
    );
    render(<LspServersPanel />);
    await waitFor(() => expect(screen.getByTestId('lsp-row-ts')).toBeTruthy());
    fireEvent.click(screen.getByTestId('lsp-test-ts'));
    await waitFor(() => expect(mocks.test).toHaveBeenCalledWith({ name: 'ts' }));
    const result = await screen.findByTestId('lsp-result-ts');
    expect(result.textContent).toContain('握手失败：spawn typescript-language-server ENOENT');
    expect(result.textContent).toContain('PATH 中未找到该命令');

    fireEvent.click(screen.getByTestId('lsp-edit-ts'));
    expect((screen.getByTestId('lsp-field-name') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('lsp-field-command') as HTMLInputElement).value).toBe('typescript-language-server');
    fireEvent.click(screen.getByTestId('lsp-cancel'));

    fireEvent.click(screen.getByTestId('lsp-delete-ts'));
    expect(screen.getByTestId('lsp-delete-confirm')).toBeTruthy();
    mocks.list.mockResolvedValueOnce({ revision: 'r2', servers: [], count: 0, errors: [] });
    fireEvent.click(screen.getByTestId('lsp-delete-confirm'));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('ts', 'r1'));
    await waitFor(() => expect(screen.getByTestId('lsp-empty')).toBeTruthy());
    expect(toast.success).toHaveBeenCalled();
  });
});
