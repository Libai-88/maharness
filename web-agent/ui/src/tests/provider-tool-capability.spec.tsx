import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ToolCapabilityBadge, ToolCapabilityDetails } from '../components/ProviderToolCapability';
import type { ProviderInfo } from '../types';

function providerWith(toolCheck?: ProviderInfo['toolCheck']): ProviderInfo {
  return {
    id: 'p1',
    label: 'MAGPIE',
    baseUrl: 'http://127.0.0.1:3425/v1',
    model: 'workbuddy/hy4.1-flash',
    protocol: 'openai',
    enabled: true,
    apiKeyMasked: 'ma****',
    hasKey: true,
    createdAt: 1,
    updatedAt: 1,
    toolCheck,
  } as ProviderInfo;
}

describe('ProviderToolCapability 扩展实测徽标', () => {
  it('未探测时不把 unknown 显示成支持', () => {
    render(<ToolCapabilityBadge provider={providerWith({ status: 'confirmed' })} />);
    expect(screen.getByLabelText('流式工具实测：未探测')).toBeTruthy();
    expect(screen.getByLabelText('并行工具实测：未探测')).toBeTruthy();
    expect(screen.queryByLabelText('流式工具实测：已支持')).toBeNull();
  });

  it('true 显示已支持，false 显示未通过', () => {
    render(<ToolCapabilityBadge provider={providerWith({ status: 'confirmed', streamingToolCalls: true, parallelToolCalls: false })} />);
    expect(screen.getByLabelText('流式工具实测：已支持')).toBeTruthy();
    expect(screen.getByLabelText('并行工具实测：未通过')).toBeTruthy();
  });

  it('详情说明明确未探测与传输失败口径', () => {
    render(<ToolCapabilityDetails provider={providerWith({ status: 'unknown' })} />);
    expect(screen.getByText(/未探测.*不代表支持/)).toBeTruthy();
  });
});
