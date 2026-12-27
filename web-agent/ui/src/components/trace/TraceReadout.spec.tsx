import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import TraceReadout from './TraceReadout';

describe('TraceReadout', () => {
  it('真实 L3 口径：命中条不打斜纹，读数窗保留原文说明与计数带', () => {
    const { container } = render(
      <TraceReadout
        stats={{
          trace: { steps: 9, llmCalls: 3, toolCalls: 3, totalCost: 0.0186, totalTokensIn: 6780, totalTokensOut: 572 },
          cache: { l1Hits: 3, l2Hits: 2, l3RealTokens: 12400, l3RealMissTokens: 3100 },
          l1Enabled: true,
        }}
      />,
    );
    const meter = container.querySelector('.rt-meter');
    expect(meter?.getAttribute('data-estimated')).toBe('false');
    expect(meter?.querySelector('i')?.getAttribute('style')).toContain('width: 80%');
    const gauges = [...container.querySelectorAll('.rt-gauge')].map((gauge) => gauge.textContent);
    expect(gauges[0]).toBe('缓存命中率80%L3 真实命中 12,400 tok · L1 3 · L2 2');
    expect(gauges[1]).toBe('本次成本$0.019输入 6,780 · 输出 572');
    // 步骤构成条：三段各占 1/3，图例含「其余 3」；CSSOM 序列化精度随 jsdom 版本变化，按数值断言
    const shares = [...container.querySelectorAll('.rt-mix-bar > i')].map((bar) =>
      Number.parseFloat(bar.getAttribute('style')?.match(/width:\s*([\d.]+)%/)?.[1] ?? ''),
    );
    expect(shares).toHaveLength(3);
    for (const share of shares) expect(share).toBeCloseTo(33.3333, 3);
    expect(container.querySelector('.rt-mix-legend')?.textContent).toBe('步骤 9LLM 3工具 3其余 3');
  });

  it('估算口径：标注（估算）且命中条带斜纹标记；没有其余段时不出现「其余」', () => {
    const { container } = render(
      <TraceReadout
        stats={{
          trace: { steps: 4, llmCalls: 4, toolCalls: 0, totalCost: 0.002, totalTokensIn: 100, totalTokensOut: 20, cacheHits: 2 },
          cache: { l1Hits: 1, l2Hits: 0 },
          l1Enabled: true,
        }}
      />,
    );
    expect(container.querySelector('.rt-gauge-label')?.textContent).toBe('缓存命中率（估算）');
    expect(container.querySelector('.rt-meter')?.getAttribute('data-estimated')).toBe('true');
    expect(container.querySelector('.rt-mix-legend')?.textContent).toBe('步骤 4LLM 4工具 0');
    expect(container.querySelectorAll('.rt-mix-bar > i')).toHaveLength(1);
  });
});
