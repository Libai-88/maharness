import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import McpAdminSection from './McpAdminSection';

const serverItem = {
  name: 'code-server',
  type: 'http',
  url: 'http://127.0.0.1:9000/mcp',
  envKeys: ['API_TOKEN'],
  headerKeys: [],
  approval: true,
  prompts: ['daily-summary'],
  toolPolicies: {},
  toolStates: [
    { name: 'fs_read', exposedName: 'mcp_code-server_fs_read', enabled: true, approval: true },
    { name: 'fs_write', exposedName: 'mcp_code-server_fs_write', enabled: true, approval: true },
  ],
  state: 'connected',
  toolCount: 2,
  reconnect: { auto: false, maxAttempts: 5, backoffMs: 2000, maxBackoffMs: 60000 },
};

let templates = [
  {
    id: 'pt_1',
    title: '代码审查',
    description: '审查代码',
    content: '审查 {{file}}',
    tags: ['dev'],
    arguments: [{ name: 'file', required: true }],
    favorite: false,
    useCount: 0,
    createdAt: 1,
    updatedAt: 1,
  },
];

function mockFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const json = (data: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

  if (url === '/api/mcp/servers' && method === 'GET') return json({ ok: true, servers: [serverItem] });
  if (url.endsWith('/tool-policy') && method === 'POST') {
    const updated = { ...serverItem, toolPolicies: { [body.tool]: { enabled: body.enabled } } };
    return json({ ok: true, server: updated });
  }
  if (url.endsWith('/reconnect') && method === 'POST') return json({ ok: true, server: serverItem });
  if (url === '/api/mcp/prompt-templates' && method === 'GET') return json({ ok: true, templates });
  if (url === '/api/mcp/prompt-templates' && method === 'POST') {
    templates = [...templates, { ...templates[0], id: 'pt_2', title: body.title, content: body.content }];
    return json({ ok: true, template: templates[1] }, 201);
  }
  if (url === '/api/mcp/prompt-templates/render' && method === 'POST') {
    return json({ ok: true, text: `${Object.values(body.vars)[0] ?? ''} 已审查`, missing: [] });
  }
  if (url.includes('/prompts') && method === 'GET') return json({ ok: true, prompts: [{ name: 'daily-summary' }] });
  return json({ ok: true });
}

describe('McpAdminSection', () => {
  beforeEach(() => {
    templates = templates.slice(0, 1);
    vi.stubGlobal('fetch', vi.fn(mockFetch));
  });

  it('渲染服务器/工具矩阵并支持工具启停与重连（不展示 env 值）', async () => {
    render(<McpAdminSection />);
    await waitFor(() => expect(screen.getByTestId('mcp-server-card-code-server')).toBeTruthy());
    expect(screen.getByText('env: API_TOKEN（值已隐藏）')).toBeTruthy();
    expect(screen.getByTestId('mcp-tool-row-fs_write')).toBeTruthy();

    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fireEvent.click(screen.getByLabelText('启用工具 fs_write'));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/tool-policy') && JSON.parse(c[1].body).enabled === false)).toBe(true),
    );

    fireEvent.click(screen.getByTestId('mcp-reconnect-code-server'));
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/reconnect'))).toBe(true));
  });

  it('支持创建 Prompt 模板并渲染变量预览', async () => {
    render(<McpAdminSection />);
    await waitFor(() => expect(screen.getByText('代码审查')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /新建模板/ }));
    fireEvent.change(screen.getByLabelText('模板标题'), { target: { value: '日报模板' } });
    fireEvent.change(screen.getByLabelText('模板正文'), { target: { value: '总结 {{topic}}' } });
    fireEvent.click(screen.getByRole('button', { name: '创建模板' }));

    await waitFor(() => expect(screen.getByText('日报模板')).toBeTruthy());
    fireEvent.click(screen.getAllByRole('button', { name: '渲染' }).at(-1)!);
    fireEvent.change(screen.getByLabelText('topic'), { target: { value: '本周进展' } });
    fireEvent.click(screen.getByRole('button', { name: '生成预览' }));
    await waitFor(() => expect((screen.getByLabelText('模板渲染结果') as HTMLTextAreaElement).value).toBe('本周进展 已审查'));
  });
});
