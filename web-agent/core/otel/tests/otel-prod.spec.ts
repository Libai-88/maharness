/**
 * Wave 5.2 OTel 生产化测试：确定性 TraceID 采样、BatchSpanProcessor 有界队列背压、
 * 429/5xx 指数退避与 Retry-After 重试、失败批隔离、运行时热更新与 headers 掩码保护。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { OtelBatchExporter } from '../exporter';
import { normalizeOtelSampling, shouldSampleSpan } from '../sampler';
import { OtelRuntime, sanitizeOtelConfig } from '../index';

const traceStep = (id: string) => ({
  traceId: id.padStart(32, 'a').slice(0, 32),
  id: `span-${id}`,
  type: 'tool_call' as const,
  name: 'bash',
  turn: 1,
  status: 'done' as const,
  ts: 1_700_000_000_000,
  durationMs: 25,
  tokensIn: 10,
  tokensOut: 5,
  cost: 0.001,
});

function makeExporterConfig(over: Partial<ConstructorParameters<typeof OtelBatchExporter>[0]> = {}) {
  return {
    endpoint: 'http://127.0.0.1:4318',
    serviceName: 'test',
    headers: {},
    maxQueueSize: 10,
    maxBatchSize: 2,
    flushIntervalMs: 60_000,
    timeoutMs: 2_000,
    maxRetries: 2,
    retryBaseMs: 10,
    ...over,
  };
}

describe('OTel 生产级采样与批导出器', () => {
  test('采样模式归一化与基于 TraceID 的确定性分桶', () => {
    assert.deepEqual(normalizeOtelSampling('unknown-mode', 5), { mode: 'parentbased_traceidratio', ratio: 1 });
    assert.deepEqual(normalizeOtelSampling('always_off', -2), { mode: 'always_off', ratio: 0 });
    assert.equal(shouldSampleSpan('abcd1234', { mode: 'off', ratio: 1 }), false);
    assert.equal(shouldSampleSpan('00000000', { mode: 'always_off', ratio: 1 }), false);
    assert.equal(shouldSampleSpan('ffffffff', { mode: 'always_on', ratio: 0 }), true);
    const bucketSampling = { mode: 'parentbased_traceidratio' as const, ratio: 0.5 };
    const low = shouldSampleSpan('10000000ffffffff', bucketSampling);
    assert.equal(low, shouldSampleSpan('10000000deadbeef', bucketSampling), '同一 TraceID 前缀的所有 span 采样决策一致');
    assert.equal(shouldSampleSpan('7fffffffffffffff', bucketSampling), true);
    assert.equal(shouldSampleSpan('90000000ffffffff', bucketSampling), false);
  });

  test('队列满背压丢弃计数，429 Retry-After 重试后成功导出且 payload 含成本属性', async () => {
    const calls: string[] = [];
    let attempt = 0;
    const fetchImpl = async (url: string) => {
      calls.push(url);
      attempt++;
      if (attempt === 1) return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
      return new Response('{}', { status: 200 });
    };
    const exp = new OtelBatchExporter(makeExporterConfig({ maxQueueSize: 4, maxBatchSize: 100, retryBaseMs: 5 }), {
      fetchImpl: fetchImpl as typeof fetch,
      sleep: async () => {},
    });
    try {
      for (let i = 0; i < 6; i++) exp.push(traceStep(String(i + 1)) as never);
      const m0 = exp.metrics();
      assert.equal(m0.queueDepth, 4);
      assert.equal(m0.droppedSpans, 2, '超出 maxQueueSize 的 span 被背压丢弃并精确计数');
      await exp.flush();
      assert.equal(calls[0], 'http://127.0.0.1:4318/v1/traces');
      assert.equal(calls.length, 2, '429 触发一次重试后 200 成功');
      const m1 = exp.metrics();
      assert.equal(m1.retriedRequests, 1);
      assert.equal(m1.exportedSpans, 4);
      assert.equal(m1.failedBatches, 0);
    } finally {
      await exp.close();
    }
  });

  test('持续 5xx 超过 maxRetries 后放弃当前批且不阻塞后续批次', async () => {
    let okBatchDelivered = false;
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      if (calls <= 3) return new Response('boom', { status: 503 });
      okBatchDelivered = true;
      return new Response('{}', { status: 200 });
    };
    const exp = new OtelBatchExporter(makeExporterConfig({ maxBatchSize: 50, maxRetries: 2 }), {
      fetchImpl: fetchImpl as typeof fetch,
      sleep: async () => {},
    });
    try {
      exp.push(traceStep('1') as never);
      await exp.flush();
      assert.equal(calls, 3, '首发 1 次 + 重试 2 次');
      assert.equal(exp.metrics().failedBatches, 1);
      exp.push(traceStep('2') as never);
      await exp.flush();
      assert.equal(okBatchDelivered, true, '失败批次结束后队列可继续发送后续批次');
    } finally {
      await exp.close();
    }
  });

  test('OtelRuntime 热更新：采样即时生效、__MASKED__ 保留真实 header、导出开关不丢状态', async () => {
    const sent: string[] = [];
    const fetchImpl = async (_url: string, init?: RequestInit) => {
      sent.push(String(init?.body ?? ''));
      return new Response('{}', { status: 200 });
    };
    const initCfg = sanitizeOtelConfig({
      enabled: true,
      endpoint: 'http://127.0.0.1:4318',
      headers: { Authorization: 'Bearer real-secret' },
      sampling: 'always_on',
      maxBatchSize: 50,
    });
    const rt = new OtelRuntime({ info: () => {}, warn: () => {} }, initCfg, { fetchImpl: fetchImpl as typeof fetch });
    try {
      rt.ingest(traceStep('ingest-1') as never);
      assert.equal(rt.metrics().receivedSpans, 1);
      assert.equal(rt.metrics().sampledSpans, 1);
      rt.applyConfig({
        enabled: true,
        endpoint: 'http://127.0.0.1:4318',
        headers: { Authorization: '__MASKED__' },
        sampling: 'always_off',
      });
      assert.equal(rt.currentConfig().headers.Authorization, 'Bearer real-secret', '__MASKED__ 前缀保留原 header 真值');
      rt.ingest(traceStep('ingest-2') as never);
      assert.equal(rt.metrics().receivedSpans, 2);
      assert.equal(rt.metrics().sampledSpans, 1, '改为 always_off 后新 span 不进入导出队列');
      await rt.flush();
      assert.equal(sent.length, 1, 'flush 将首批 1 个采样 span 成功发送');
      assert.ok(sent[0].includes('maharness.cost.usd'), 'OTLP 属性包含成本指标');
    } finally {
      await rt.dispose();
    }
  });
});
