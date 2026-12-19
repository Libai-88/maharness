import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RunInfo } from '../run-api';
import CacheInsights from '../components/stats/CacheInsights';
import RunBillingCache from '../components/RunBillingCache';
import RunCacheLedger from '../components/RunCacheLedger';

const run = (patch: Partial<RunInfo> = {}): RunInfo =>
  ({
    id: 'run-1',
    sessionId: 'session-1',
    objective: '缓存验收',
    providerId: 'deepseek',
    model: 'deepseek-chat',
    status: 'completed',
    cost: 0.01,
    tokensIn: 1000,
    tokensOut: 100,
    createdAt: 1,
    updatedAt: 2,
    ...patch,
  }) as unknown as RunInfo;

describe('缓存运营洞察卡', () => {
  it('告警态展示反馈覆盖率与骤降归因', () => {
    render(
      <CacheInsights
        insights={{
          feedback: {
            status: 'alert',
            coverage: 40,
            reportedRequests: 4,
            absentRequests: 6,
            message: '缓存反馈覆盖率仅 40%',
          },
          rateDrop: {
            dropped: true,
            recentRate: 10,
            previousRate: 80,
            delta: 70,
            changeReason: 'prefix-change',
            causeLabel: '前缀指纹已变',
            summary: '近期真实命中率从 80% 降至 10%',
            recentSamples: 5,
            previousSamples: 5,
          },
        }}
      />,
    );
    expect(screen.getByRole('region', { name: '缓存运营提示' })).toBeTruthy();
    expect(screen.getByText('40%')).toBeTruthy();
    expect(screen.getByText('-70pt')).toBeTruthy();
    expect(screen.getByText(/前缀指纹已变/)).toBeTruthy();
  });
});

describe('运行检修台计费提示与缓存账本组合', () => {
  it('无缓存字段时仍显示计费提示', () => {
    render(<RunBillingCache run={run({ billingNotice: '当前为预估计费说明' })} />);
    expect(screen.getByRole('status').textContent).toBe('当前为预估计费说明');
    expect(screen.queryByRole('region', { name: '缓存账本' })).toBeNull();
  });
});

describe('运行检修台缓存账本', () => {
  it('无缓存字段时不渲染', () => {
    const { container } = render(<RunCacheLedger run={run()} />);
    expect(container.firstChild).toBeNull();
  });

  it('负净节省给出警示与供应商反馈次数', () => {
    render(
      <RunCacheLedger
        run={run({
          tokensCached: 800,
          tokensCacheMiss: 200,
          cacheWriteTokens: 400,
          cacheWritePremium: 0.004,
          cacheGrossSaved: 0.002,
          cacheNetSaved: -0.002,
          cacheFeedback: { reported: 3, absent: 1 },
        })}
      />,
    );
    expect(screen.getByRole('region', { name: '缓存账本' })).toBeTruthy();
    expect(screen.getByText('净节省 -$0.0020')).toBeTruthy();
    expect(screen.getByText(/有 3 次 \/ 无 1 次/)).toBeTruthy();
    expect(screen.getByText(/负收益：写入溢价高于命中节省/)).toBeTruthy();
  });
});
