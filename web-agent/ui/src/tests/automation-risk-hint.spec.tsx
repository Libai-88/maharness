import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RiskPolicyHint } from '../generated/contracts';
import AutomationRiskHint from '../components/automations/AutomationRiskHint';

const highHint: RiskPolicyHint = {
  version: 'risk-rules-v1',
  level: 'high',
  tags: ['automation_external_trigger', 'prompt_injection_sensitive'],
  reasons: ['由网址或工作区文件变化自动触发，可能在你不操作时执行'],
  evidenceRefs: ['trigger:url'],
  confidence: 0.9,
  recommendedChecks: ['trigger source review', 'side-effect check'],
  requiredChecks: [],
  reviewProfile: 'full',
  evidenceDisplayHint: 'summary',
};

describe('AutomationRiskHint 自动化确认风险提示', () => {
  it('待确认时展示风险等级、原因、建议验证与确认说明', () => {
    render(<AutomationRiskHint hint={highHint} pending />);
    expect(screen.getByTestId('automation-risk-hint')).toBeTruthy();
    expect(screen.getByText('高风险')).toBeTruthy();
    expect(screen.getByText(/由网址或工作区文件变化自动触发/)).toBeTruthy();
    expect(screen.getByText(/建议验证：trigger source review、side-effect check/)).toBeTruthy();
    expect(screen.getByText(/确认前请核对以上风险；确认后任务才会启用/)).toBeTruthy();
  });

  it('低风险且无检查建议时不渲染任何内容', () => {
    const { container } = render(
      <AutomationRiskHint hint={{ ...highHint, level: 'low', tags: [], reasons: [], recommendedChecks: [], requiredChecks: [] }} />,
    );
    expect(container.firstChild).toBeNull();
  });
});
