import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ObservabilitySection from '../components/observability/ObservabilitySection';
import ToolProfilesCard from '../components/observability/ToolProfilesCard';
import { observabilityApi } from '../observability-api';

vi.mock('../observability-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../observability-api')>();
  return {
    ...actual,
    downloadCostCsv: vi.fn(async () => 'maharness-cost-model.csv'),
    observabilityApi: {
      toolProfiles: vi.fn(),
      setDisabledTools: vi.fn(),
      otel: vi.fn(),
      saveOtel: vi.fn(),
      flushOtel: vi.fn(),
      budget: vi.fn(),
      saveBudget: vi.fn(),
      dismissBudgetAlert: vi.fn(),
      attribution: vi.fn(),
      cacheDiagnostics: vi.fn(),
      pluginOps: vi.fn(),
      savePluginPolicy: vi.fn(),
      restartPlugin: vi.fn(),
    },
  };
});

const mocked = vi.mocked(observabilityApi);

const profile = (name: string, disabled: boolean) => ({
  name,
  calls: 10,
  okCalls: 8,
  errorCalls: 2,
  cancelledCalls: 0,
  failureRatePct: 20,
  avgMs: 50,
  p50Ms: 40,
  p95Ms: 90,
  maxMs: 100,
  tokensIn: 100,
  tokensOut: 50,
  costUsd: 0.01,
  disabled,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocked.toolProfiles.mockResolvedValue({ ok: true, profiles: [profile('bash', false), profile('read_file', false)], disabled: [] });
  mocked.setDisabledTools.mockResolvedValue({ ok: true, disabled: ['bash'] });
  mocked.otel.mockResolvedValue({
    ok: true,
    config: {
      enabled: true,
      endpoint: 'http://127.0.0.1:4318',
      serviceName: 'mh',
      headers: { Authorization: '__MASKED__' },
      sampling: 'parentbased_traceidratio',
      samplingRatio: 0.5,
      maxQueueSize: 512,
      maxBatchSize: 100,
      flushIntervalMs: 2000,
      timeoutMs: 10000,
      maxRetries: 2,
    },
    status: { queueDepth: 2, exportedSpans: 40, droppedSpans: 0, failedBatches: 0, retriedRequests: 1, sampledSpans: 20 },
  });
  mocked.saveOtel.mockImplementation(async (input) => ({
    ok: true,
    config: {
      enabled: true,
      endpoint: 'http://127.0.0.1:4318',
      serviceName: 'mh',
      headers: { Authorization: '__MASKED__' },
      sampling: 'always_on',
      samplingRatio: 0.8,
      maxQueueSize: 512,
      maxBatchSize: 100,
      flushIntervalMs: 2000,
      timeoutMs: 10000,
      maxRetries: 2,
      ...input,
    },
    status: { queueDepth: 0, exportedSpans: 40 },
  }));
  mocked.budget.mockResolvedValue({
    ok: true,
    config: { monthlyLimitUsd: 10, dailyLimitUsd: 0, warnThresholdsPct: [50, 80, 100] },
    evaluation: { status: 'warning', monthCost: 8, dayCost: 1, monthLimitUsd: 10, dayLimitUsd: 0, monthPct: 80, dayPct: 0 },
    alerts: [{ id: 'al1', kind: 'monthly', thresholdPct: 80, severity: 'warning', usedPct: 80, usedUsd: 8, limitUsd: 10, triggeredAt: 1 }],
  });
  mocked.dismissBudgetAlert.mockResolvedValue({ ok: true, removed: true });
  mocked.attribution.mockResolvedValue({
    ok: true,
    groupBy: 'model',
    rows: [{ key: 'm1', runs: 2, tokensIn: 100, tokensOut: 20, costUsd: 1.5, sharePct: 100 }],
  });
  mocked.cacheDiagnostics.mockResolvedValue({
    ok: true,
    diagnosis: {
      totalEvents: 3,
      avoidableEvents: 2,
      avoidablePct: 66.7,
      topReason: 'tools-changed',
      summary: '建议稳定工具列表',
      buckets: [],
    },
  });
  mocked.pluginOps.mockResolvedValue({
    ok: true,
    policy: { autoRestart: true, maxRestarts: 3, windowMs: 60000, backoffMs: 2000, autoDisableOnCrashLoop: true },
    plugins: [
      {
        pluginId: 'p1',
        name: 'P1',
        version: '1',
        state: 'started',
        process: { pid: 1, alive: true, rssBytes: 1048576 },
        toolCalls: 1,
        toolErrors: 0,
        toolErrorRatePct: 0,
        restartsInWindow: 1,
        circuitOpen: false,
      },
    ],
  });
  mocked.savePluginPolicy.mockImplementation(async (policy) => ({ ok: true, policy, plugins: [] }) as never);
  mocked.restartPlugin.mockResolvedValue({ ok: true });
});

describe('观测与成本面板组件', () => {
  it('工具画像禁用开关提交当前全部禁用集合并重新拉取', async () => {
    render(<ToolProfilesCard refreshToken={0} />);
    const buttons = await screen.findAllByRole('button', { name: '禁用' });
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(mocked.setDisabledTools).toHaveBeenCalledWith(['bash']));
    expect(mocked.toolProfiles.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('OTel 面板保留 __MASKED__ header 并支持修改采样策略与手动 flush', async () => {
    render(<ObservabilitySection />);
    fireEvent.click(await screen.findByRole('button', { name: '全量采样' }));
    fireEvent.click(screen.getByRole('button', { name: '立即 Flush' }));
    await waitFor(() => expect(mocked.flushOtel).toHaveBeenCalledTimes(1));
    const headersInput = screen.getByLabelText('OTLP 请求头 JSON');
    expect(headersInput).toHaveProperty('value', expect.stringContaining('__MASKED__'));
  });

  it('预算告警忽略调用 dismiss 接口，插件手动重启调用 restart 接口', async () => {
    render(<ObservabilitySection />);
    fireEvent.click(await screen.findByRole('button', { name: '忽略告警' }));
    await waitFor(() => expect(mocked.dismissBudgetAlert).toHaveBeenCalledWith('al1'));
    fireEvent.click(screen.getByRole('button', { name: /重启$/ }));
    await waitFor(() => expect(mocked.restartPlugin).toHaveBeenCalledWith('p1', 'restart'));
  });
});
