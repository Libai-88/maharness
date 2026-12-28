import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PlanEditorPanel from '../components/chat/PlanEditorPanel';
import McpToolPolicyTable from '../components/mcp-admin/McpToolPolicyTable';
import type { McpServerAdminItem } from '../mcp-admin-api';
import type { PlanState } from '../types';
import { toast } from 'sonner';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  cancel: vi.fn(),
  onToggle: vi.fn(),
  onClear: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('../utils/plan-api', () => ({
  planGovApi: { get: mocks.get, update: mocks.update, cancel: mocks.cancel, reorder: vi.fn() },
}));

const basePlan: PlanState = {
  objective: '交付 Wave 5.6',
  steps: [
    { id: 's1', title: '搜索工具外置', status: 'done' },
    { id: 's2', title: '计划编辑器', status: 'pending' },
  ],
  current: 1,
  completed: false,
  createdAt: 1,
  revision: 3,
  status: 'active',
};

function openEditor() {
  const view = render(<PlanEditorPanel plan={basePlan} sessionId="sess-1" />);
  fireEvent.click(view.container.querySelector('[data-testid="plan-editor-toggle"]') as HTMLButtonElement);
  return view;
}

describe('Wave 5.6 计划编辑器', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('编辑步骤标题后保存会带 expectedRevision 乐观锁提交', async () => {
    mocks.update.mockResolvedValue({ ok: true, plan: { ...basePlan, revision: 4 } });
    openEditor();
    const title = screen.getByLabelText('步骤 2 标题') as HTMLInputElement;
    fireEvent.change(title, { target: { value: '计划编辑器（已改）' } });
    fireEvent.click(screen.getByTestId('plan-save-edit'));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    const [sid, payload] = mocks.update.mock.calls[0] as [
      string,
      { expectedRevision: number; objective: string; steps: { id?: string; title: string }[] },
    ];
    expect(sid).toBe('sess-1');
    expect(payload.expectedRevision).toBe(3);
    expect(payload.objective).toBe('交付 Wave 5.6');
    expect(payload.steps[1]?.title).toBe('计划编辑器（已改）');
    expect(toast.success).toHaveBeenCalled();
  });

  it('409 版本冲突时提示冲突并刷新计划，不静默覆盖草稿', async () => {
    mocks.update.mockRejectedValue(new Error('计划已被他人或模型更新（期望 revision=3，当前=4）'));
    mocks.get.mockResolvedValue({ plan: { ...basePlan, revision: 4 } });
    openEditor();
    fireEvent.click(screen.getByTestId('plan-save-edit'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String((toast.error as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0])).toContain('保存冲突');
    expect(mocks.get).toHaveBeenCalledWith('sess-1');
    expect((screen.getByLabelText('步骤 2 标题') as HTMLInputElement).value).toBe('计划编辑器');
  });

  it('取消计划必须二次确认并带原因与版本号', async () => {
    mocks.cancel.mockResolvedValue({ ok: true, plan: { ...basePlan, status: 'cancelled' } });
    openEditor();
    fireEvent.click(screen.getByTestId('plan-cancel-btn'));
    fireEvent.change(screen.getByLabelText('取消原因'), { target: { value: '需求变更' } });
    fireEvent.click(screen.getByTestId('plan-cancel-confirm'));
    await waitFor(() => expect(mocks.cancel).toHaveBeenCalledWith('sess-1', '需求变更', 3));
    expect(toast.success).toHaveBeenCalled();
  });

  it('SSE 重放同内容计划时保留编辑草稿与取消确认，不重置交互状态', async () => {
    const view = openEditor();
    const title = screen.getByLabelText('步骤 2 标题') as HTMLInputElement;
    fireEvent.change(title, { target: { value: '未保存草稿' } });
    fireEvent.click(screen.getByTestId('plan-cancel-btn'));
    fireEvent.change(screen.getByLabelText('取消原因'), { target: { value: '需求变更' } });
    const replay = { ...basePlan, steps: basePlan.steps.map((s) => ({ ...s })) };
    view.rerender(<PlanEditorPanel plan={replay} sessionId="sess-1" />);
    expect((screen.getByLabelText('步骤 2 标题') as HTMLInputElement).value).toBe('未保存草稿');
    expect((screen.getByLabelText('取消原因') as HTMLInputElement).value).toBe('需求变更');
    expect(screen.getByTestId('plan-cancel-confirm')).toBeTruthy();
  });

  it('步骤可上移/下移且已完成步骤禁止删除', () => {
    openEditor();
    const removeDone = screen.getByLabelText('删除步骤 1') as HTMLButtonElement;
    expect(removeDone.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('下移步骤 1'));
    expect((screen.getByTestId('plan-step-input-1') as HTMLInputElement).value).toBe('计划编辑器');
  });
});

const mcpServer: McpServerAdminItem = {
  name: 'fs',
  type: 'http',
  envKeys: [],
  headerKeys: [],
  approval: false,
  parallelReadOnly: true,
  prompts: [],
  toolPolicies: {},
  state: 'connected',
  toolCount: 2,
  reconnect: { auto: true, maxAttempts: 3, backoffMs: 1000, maxBackoffMs: 10000 },
  toolStates: [
    { name: 'read_file', exposedName: 'fs__read_file', enabled: true, approval: false, readOnly: true, parallelSafe: true },
    { name: 'delete_file', exposedName: 'fs__delete_file', enabled: true, approval: true, readOnly: false, parallelSafe: false },
  ],
};

describe('Wave 5.6 MCP 并行开关', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('只读免审批工具可切换并行，写/需审批工具并行开关被禁用', () => {
    const { container } = render(
      <McpToolPolicyTable server={mcpServer} busyKey={null} onToggle={mocks.onToggle} onClear={mocks.onClear} />,
    );
    const readonlySwitch = container.querySelector('[aria-label="工具 read_file 允许并行"]') as HTMLButtonElement;
    const writeSwitch = container.querySelector('[aria-label="工具 delete_file 允许并行"]') as HTMLButtonElement;
    expect(readonlySwitch.disabled).toBe(false);
    expect(writeSwitch.disabled).toBe(true);
    fireEvent.click(readonlySwitch);
    expect(mocks.onToggle).toHaveBeenCalledWith('read_file', { parallel: false });
  });

  it('已允许并行的只读工具展示「只读」「可并行」徽标', () => {
    const { container } = render(
      <McpToolPolicyTable server={mcpServer} busyKey={null} onToggle={mocks.onToggle} onClear={mocks.onClear} />,
    );
    const row = container.querySelector('[data-testid="mcp-tool-row-read_file"]') as HTMLElement;
    expect(row.textContent).toContain('只读');
    expect(row.textContent).toContain('可并行');
  });
});
