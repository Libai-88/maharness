import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  MemoryBenchmarkReportWire,
  MemoryCandidateWire,
  MemoryEmbeddingViewWire,
  MemoryGovernanceOverviewWire,
  MemoryGovernancePolicyWire,
} from '../generated/contracts';
import MemoryEmbeddingCard from '../components/settings/memory/MemoryEmbeddingCard';
import MemoryPolicyCard from '../components/settings/memory/MemoryPolicyCard';
import MemoryQualityCard from '../components/settings/memory/MemoryQualityCard';
import MemoryCandidateRow from '../components/settings/memory/MemoryCandidateRow';

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const policy: MemoryGovernancePolicyWire = {
  autoExtract: true,
  autoPromote: false,
  extractMode: 'auto',
  promoteThreshold: 0.75,
  dedupeThreshold: 0.86,
  conflictThreshold: 0.7,
  staleDays: 90,
  lowConfidence: 0.35,
  candidateTtlDays: 30,
};

const embedding: MemoryEmbeddingViewWire = {
  enabled: true,
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'nomic-embed-text',
  apiKeyEnv: 'EMBEDDING_API_KEY',
  apiKeyRef: '',
  apiKeySource: 'none',
  timeoutMs: 30000,
  dimensions: 0,
  batchSize: 4,
  maxTokensPerMonth: 1000000,
  maxCostPerMonthUsd: 0,
  pricePerMillionTokens: 0,
  source: 'settings',
  status: 'ok',
  usage: { period: '2026-12', tokens: 0, calls: 0, failures: 0, budgetDenied: 0, estimatedCostUsd: 0, updatedAt: 1 },
  budget: { tokensUsed: 0, tokensLimit: 1000000, tokensRemaining: 1000000, costUsed: 0, costLimit: 0, costRemaining: 0, usedPercent: 0 },
};

function overviewOf(policyView: MemoryGovernancePolicyWire): MemoryGovernanceOverviewWire {
  return {
    candidates: {
      items: [],
      total: 0,
      stats: { total: 0, pending: 0, promoted: 0, rejected: 0, duplicate: 0, expired: 0, conflicts: 0 },
    },
    forget: {
      items: [],
      stats: { total: 0, pending: 0, kept: 0, forgotten: 0, snoozed: 0 },
      scannedAt: 1,
    },
    embedding,
    policy: policyView,
    totals: { pendingCandidates: 0, pendingForget: 0, conflicts: 0 },
  } as unknown as MemoryGovernanceOverviewWire;
}

describe('Wave 5.9 记忆 UI', () => {
  it('Embedding 卡片：一次性 API Key 随保存提交后清空输入，状态展示密钥来源与保管库引用', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    render(<MemoryEmbeddingCard view={embedding} busy={false} onSave={onSave} />);
    const keyInput = screen.getByLabelText('API Key（写入本机加密保管库，一次性输入，保存后不回显）') as HTMLInputElement;
    expect(keyInput.type).toBe('password');
    expect(keyInput.getAttribute('placeholder')).toContain('可留空');
    fireEvent.change(keyInput, { target: { value: '  sk-one-shot-secret  ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存 Embedding 配置' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({ enabled: true, apiKey: 'sk-one-shot-secret' });
    await waitFor(() => expect(keyInput.value).toBe(''));
  });

  it('Embedding 卡片：已存保管库密钥时展示引用与来源，支持一键清除', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const stored: MemoryEmbeddingViewWire = {
      ...embedding,
      apiKeyRef: 'memory.embedding.apiKey',
      apiKeySource: 'vault',
    };
    render(<MemoryEmbeddingCard view={stored} busy={false} onSave={onSave} />);
    expect(screen.getByText('密钥：本机加密保管库')).toBeTruthy();
    expect(screen.getByTestId('memory-embedding-key-ref').textContent).toContain('memory.embedding.apiKey');
    const keyInput = screen.getByLabelText('API Key（写入本机加密保管库，一次性输入，保存后不回显）') as HTMLInputElement;
    expect(keyInput.value).toBe('');
    expect(keyInput.getAttribute('placeholder')).toContain('留空保持');
    fireEvent.click(screen.getByRole('button', { name: '清除保管库密钥' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ clearApiKey: true }));
  });

  it('Embedding 卡片：保管库引用缺失时显示密钥未配置告警语义', () => {
    const missing: MemoryEmbeddingViewWire = {
      ...embedding,
      enabled: true,
      apiKeyRef: 'memory.embedding.apiKey',
      apiKeySource: 'none',
      status: 'unconfigured',
    };
    render(<MemoryEmbeddingCard view={missing} busy={false} onSave={vi.fn().mockResolvedValue(true)} />);
    expect(screen.getByText('待配置')).toBeTruthy();
    expect(screen.getByText('密钥：未配置')).toBeTruthy();
  });

  it('治理策略：抽取模式选择随策略保存提交', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    render(<MemoryPolicyCard overview={overviewOf(policy)} busy={false} onSave={onSave} />);
    const select = screen.getByLabelText('抽取模式') as HTMLSelectElement;
    expect(select.value).toBe('auto');
    fireEvent.change(select, { target: { value: 'llm' } });
    fireEvent.click(screen.getByRole('button', { name: '保存治理策略' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({ extractMode: 'llm', autoExtract: true, autoPromote: false });
  });

  it('质量评测卡：展示 P/R/F1、噪声拒绝率、证据锚定率与未通过用例，并分别触发规则/LLM 评测', async () => {
    const report: MemoryBenchmarkReportWire = {
      mode: 'rule',
      cases: 15,
      expected: 12,
      truePositives: 10,
      falsePositives: 0,
      falseNegatives: 2,
      precision: 1,
      recall: 0.833,
      f1: 0.909,
      noiseRejection: 1,
      quoteAnchoring: 1,
      fallbacks: 0,
      failedCases: [{ caseId: 'english-preference', expected: 2, matched: 0, unexpected: [], passed: false, fallback: false }],
    };
    const onRun = vi
      .fn()
      .mockResolvedValueOnce(report)
      .mockResolvedValueOnce({ ...report, mode: 'llm', f1: 1, recall: 1, failedCases: [] });
    render(<MemoryQualityCard busy={false} onRun={onRun} />);
    fireEvent.click(screen.getByRole('button', { name: '运行规则基线' }));
    const panel = await screen.findByTestId('memory-benchmark-report');
    expect(onRun).toHaveBeenCalledWith('rule');
    expect(panel.textContent).toContain('91%');
    expect(panel.textContent).toContain('噪声拒绝率');
    expect(panel.textContent).toContain('证据原句锚定率');
    expect(panel.textContent).toContain('english-preference');
    fireEvent.click(screen.getByRole('button', { name: '运行 LLM 评测' }));
    await waitFor(() => expect(onRun).toHaveBeenCalledWith('llm'));
    await waitFor(() => expect(screen.getByTestId('memory-benchmark-report').textContent).toContain('全部用例通过'));
  });

  it('候选行：展示 LLM 抽取徽标、证据原句与多跳冲突路径', () => {
    const candidate = {
      id: 'cand_1',
      tenantId: 'default',
      text: '用户偏好小羊主题为浅色',
      normalizedKey: 'user-prefers-light',
      kind: 'preference',
      source: 'user',
      confidence: 0.9,
      score: 0.92,
      status: 'pending',
      createdAt: 1,
      updatedAt: 2,
      lastSeenAt: 2,
      seenCount: 1,
      origin: { excerpt: '小羊的主题是浅色' },
      originFingerprints: ['fp1'],
      conflictsWith: [
        { factId: 'f1', score: 0.9, reason: 'multi_hop', hops: 2, path: ['小羊', '别名', 'Kira', '主题', '浅色', '≠', '深色'] },
      ],
      extractor: 'llm',
      evidenceQuote: '小羊的主题是浅色',
      extractorModel: 'mock-llm',
    } as unknown as MemoryCandidateWire;
    render(
      <ul>
        <MemoryCandidateRow
          candidate={candidate}
          facts={[]}
          busy={false}
          onPromote={vi.fn().mockResolvedValue(true)}
          onReject={vi.fn().mockResolvedValue(true)}
        />
      </ul>,
    );
    expect(screen.getByText('LLM 抽取')).toBeTruthy();
    expect(screen.getByText('证据原句：「小羊的主题是浅色」')).toBeTruthy();
    expect(screen.getByText(/多跳矛盾/)).toBeTruthy();
    expect(screen.getByText(/小羊 → 别名 → Kira → 主题 → 浅色 → ≠ → 深色/)).toBeTruthy();
  });
});
