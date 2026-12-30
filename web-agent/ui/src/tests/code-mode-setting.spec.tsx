import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CodeModeCard from '../components/settings/CodeModeCard';
import type { ContextSettings } from '../components/settings/useContextSettings';

function makeSettings(codeModeEnabled?: boolean) {
  const patch = vi.fn().mockResolvedValue(undefined);
  const settings = {
    cfg: { agent: { maxTurns: 30, codeModeEnabled }, context: { maxTokens: 60_000 }, cache: {} },
    saving: false,
    patch,
  } as unknown as ContextSettings;
  return { settings, patch };
}

describe('CodeModeCard（codeMode.enabled 设置开关）', () => {
  it('默认关闭态渲染为未勾选，点击后通过 agent.codeModeEnabled=true 保存', () => {
    const { settings, patch } = makeSettings(undefined);
    render(<CodeModeCard settings={settings} />);
    const sw = screen.getByRole('switch');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0]?.[0]).toEqual({ agent: { codeModeEnabled: true } });
  });

  it('已开启时渲染为勾选态，点击后关闭为 codeModeEnabled=false', () => {
    const { settings, patch } = makeSettings(true);
    render(<CodeModeCard settings={settings} />);
    const sw = screen.getByRole('switch');
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0]?.[0]).toEqual({ agent: { codeModeEnabled: false } });
  });
});
