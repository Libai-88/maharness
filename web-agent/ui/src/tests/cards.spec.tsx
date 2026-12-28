import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SessionCards from '../components/chat/SessionCards';
import { cardsApi, CARD_TOKEN_HEADER, type CardViewWire } from '../cards-api';
import { useCards } from '../hooks/useCards';
import { subscribeEvents } from '../api';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, subscribeEvents: vi.fn(() => vi.fn()) };
});

const expiresAt = Date.now() + 60_000;

function questionCard(overrides: Partial<CardViewWire> = {}): CardViewWire {
  return {
    id: 'card_q1',
    kind: 'question',
    status: 'pending',
    title: '选择实现方案',
    body: '需要你确认采用哪种方案。',
    payload: {
      options: [
        { id: 'a', label: '方案 A', description: '渐进式迁移' },
        { id: 'b', label: '方案 B' },
      ],
      allowFreeText: true,
    },
    sessionId: 's1',
    createdAt: Date.now(),
    expiresAt,
    cardToken: 'tok_q1',
    ...overrides,
  };
}

function secretCard(): CardViewWire {
  return {
    id: 'card_s1',
    kind: 'secret',
    status: 'pending',
    title: '请填写 GitHub Token',
    body: '只用于本机 push。',
    payload: { secretRef: 'github.token' },
    sessionId: 's1',
    createdAt: Date.now(),
    expiresAt,
    cardToken: 'tok_s1',
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SessionCards 通用交互卡片', () => {
  it('question 卡片提交所选选项与自由文本', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const card = questionCard();
    render(<SessionCards cards={[card]} nowTick={Date.now()} onRespond={onRespond} />);
    fireEvent.click(screen.getByRole('button', { name: /方案 A/ }));
    fireEvent.change(screen.getByLabelText('自由回答'), { target: { value: '保留旧配置兼容' } });
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }));
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(card, { answer: { optionId: 'a', text: '保留旧配置兼容' } }));
  });

  it('question 空提交给出校验提示，取消直接回传 cancel', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const card = questionCard();
    render(<SessionCards cards={[card]} nowTick={Date.now()} onRespond={onRespond} />);
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }));
    expect(await screen.findByText('请选择一个选项或填写回答')).toBeTruthy();
    expect(onRespond).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(card, { action: 'cancel' }));
  });

  it('secret 卡片使用 password 输入，提交后清空且不回显明文', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const card = secretCard();
    render(<SessionCards cards={[card]} nowTick={Date.now()} onRespond={onRespond} />);
    const input = screen.getByLabelText(/密钥值/) as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.autocomplete).toBe('new-password');
    fireEvent.change(input, { target: { value: 'ghp_topsecret123456' } });
    fireEvent.click(screen.getByRole('button', { name: '安全保存' }));
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(card, { value: 'ghp_topsecret123456' }));
    await waitFor(() => expect(input.value).toBe(''));
    expect(document.body.innerHTML).not.toContain('ghp_topsecret123456');
  });

  it('secret 卡片保管库不可用时显示错误且不回显明文', async () => {
    const error = Object.assign(new Error('vault unavailable'), { code: 'SECRET_VAULT_UNAVAILABLE' });
    const onRespond = vi.fn().mockRejectedValue(error);
    render(<SessionCards cards={[secretCard()]} nowTick={Date.now()} onRespond={onRespond} />);
    fireEvent.change(screen.getByLabelText(/密钥值/), { target: { value: 'ghp_never_shown' } });
    fireEvent.click(screen.getByRole('button', { name: '安全保存' }));
    expect(await screen.findByText(/本机加密保管库尚未就绪/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('ghp_never_shown');
  });

  it('question 卡片初始聚焦首个选项，方向键移动并支持 Ctrl+Enter 提交', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const card = questionCard();
    render(<SessionCards cards={[card]} nowTick={Date.now()} onRespond={onRespond} />);
    const optionA = screen.getByRole('button', { name: /方案 A/ });
    const optionB = screen.getByRole('button', { name: /方案 B/ });
    expect(document.activeElement).toBe(optionA);
    fireEvent.keyDown(optionA, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(optionB);
    fireEvent.keyDown(optionB, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(optionA);
    expect(screen.getByTestId('card-question').getAttribute('aria-keyshortcuts')).toContain('Control+Enter');
    fireEvent.click(optionB);
    const input = screen.getByLabelText('自由回答');
    expect(input.getAttribute('aria-keyshortcuts')).toBe('Control+Enter Meta+Enter');
    fireEvent.change(input, { target: { value: '直接用 B' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(card, { answer: { optionId: 'b', text: '直接用 B' } }));
  });

  it('question 卡片按 Esc 发送取消，空提交错误通过 alert 播报', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const card = questionCard();
    const { unmount } = render(<SessionCards cards={[card]} nowTick={Date.now()} onRespond={onRespond} />);
    const optionA = screen.getByRole('button', { name: /方案 A/ });
    fireEvent.click(optionA);
    fireEvent.keyDown(optionA, { key: 'Escape' });
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(card, { action: 'cancel' }));
    unmount();
    const secondRespond = vi.fn().mockResolvedValue(undefined);
    render(<SessionCards cards={[card]} nowTick={Date.now()} onRespond={secondRespond} />);
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }));
    expect((await screen.findByRole('alert')).textContent).toContain('请选择一个选项或填写回答');
  });

  it('secret 输入支持显隐切换、Enter 提交并在成功后恢复隐藏与清空', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const card = secretCard();
    render(<SessionCards cards={[card]} nowTick={Date.now()} onRespond={onRespond} />);
    const input = screen.getByLabelText(/密钥值/) as HTMLInputElement;
    const toggle = screen.getByRole('button', { name: '显示密钥' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(input.id);
    fireEvent.click(toggle);
    expect(input.type).toBe('text');
    expect(screen.getByRole('button', { name: '隐藏密钥' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(input, { target: { value: 'ghp_keyboard_secret' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(card, { value: 'ghp_keyboard_secret' }));
    await waitFor(() => expect(input.value).toBe(''));
    expect(input.type).toBe('password');
  });

  it('卡片卸载时把焦点归还给进入前的控件', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const card = questionCard();
    const { rerender } = render(<button type="button">触发按钮</button>);
    const trigger = screen.getByRole('button', { name: '触发按钮' });
    trigger.focus();
    rerender(
      <>
        <button type="button">触发按钮</button>
        <SessionCards cards={[card]} nowTick={Date.now()} onRespond={onRespond} />
      </>,
    );
    const optionA = screen.getByRole('button', { name: /方案 A/ });
    expect(document.activeElement).toBe(trigger);
    act(() => optionA.focus());
    expect(document.activeElement).toBe(optionA);
    rerender(<button type="button">触发按钮</button>);
    expect(document.activeElement).toBe(trigger);
  });
});

function CardsProbe() {
  const { cards } = useCards('s1');
  return <div data-testid="cards-probe">{cards.map((card) => card.id).join(',') || 'none'}</div>;
}

describe('useCards 与卡片 API', () => {
  it('订阅卡片事件后自动刷新当前会话待处理卡片', async () => {
    const list = vi
      .spyOn(cardsApi, 'list')
      .mockResolvedValueOnce({ cards: [] })
      .mockResolvedValueOnce({ cards: [questionCard()] });
    render(<CardsProbe />);
    await waitFor(() => expect(screen.getByTestId('cards-probe').textContent).toBe('none'));
    expect(subscribeEvents).toHaveBeenCalled();
    const calls = vi.mocked(subscribeEvents).mock.calls;
    const handler = calls[calls.length - 1][0];
    act(() => handler({ type: 'card.requested', data: { cardId: 'card_q1' } } as never));
    await waitFor(() => expect(screen.getByTestId('cards-probe').textContent).toBe('card_q1'), { timeout: 2000 });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('cardsApi.respond 带卡片凭据头与幂等键', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await cardsApi.respond('card_q1', { answer: { optionId: 'a' } }, 'tok_q1');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).get(CARD_TOKEN_HEADER)).toBe('tok_q1');
    const body = JSON.parse(String(init.body)) as { answer: { optionId: string }; idempotencyKey: string };
    expect(body.answer.optionId).toBe('a');
    expect(body.idempotencyKey.length).toBeGreaterThan(8);
  });
});
