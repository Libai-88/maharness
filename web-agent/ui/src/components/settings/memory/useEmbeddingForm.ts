import { useEffect, useState } from 'react';
import type { MemoryEmbeddingViewWire } from '@/generated/contracts';
import { memoryGovernanceApi } from '@/memory-governance-api';
import type { MemoryEmbeddingPatchInput } from '@/memory-governance-api';
import { memoryErrorMessage } from './useMemoryAdmin';
import type { ConfigSlice, EmbeddingDraft } from './memory-embedding-draft';
import { embeddingDraftOf, embeddingPatchOfDraft, embeddingSliceOf } from './memory-embedding-draft';

export function useEmbeddingForm(
  view: MemoryEmbeddingViewWire,
  busy: boolean,
  onSave: (patch: MemoryEmbeddingPatchInput) => Promise<boolean>,
) {
  const [draft, setDraft] = useState<EmbeddingDraft>(() => embeddingDraftOf(embeddingSliceOf(view)));
  const [problem, setProblem] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const serverKey = JSON.stringify(embeddingSliceOf(view));

  useEffect(() => {
    setDraft(embeddingDraftOf(JSON.parse(serverKey) as ConfigSlice));
    setProblem(null);
    setTestResult(null);
  }, [serverKey]);

  const runTest = async () => {
    const patch = embeddingPatchOfDraft(draft);
    if (typeof patch === 'string') return setProblem(patch);
    if (!patch.baseUrl || !patch.model) return setProblem('测试连接前请填写服务地址与模型名');
    setProblem(null);
    setTesting(true);
    try {
      const result = await memoryGovernanceApi.testEmbedding(patch);
      const text = result.ok
        ? `连接成功：${result.model} · ${result.dimensions ?? '未知'} 维 · ${result.latencyMs} ms`
        : `连接失败：${result.error ?? '未知错误'}`;
      setTestResult({ ok: result.ok, text });
    } catch (error) {
      setTestResult({ ok: false, text: `连接失败：${memoryErrorMessage(error)}` });
    } finally {
      setTesting(false);
    }
  };

  const submit = async () => {
    const patch = embeddingPatchOfDraft(draft);
    if (typeof patch === 'string') return setProblem(patch);
    setProblem(null);
    if (await onSave(patch)) {
      setTestResult(null);
      setDraft((current) => ({ ...current, apiKey: '' }));
    }
  };

  const clearKey = async () => {
    setProblem(null);
    if (await onSave({ clearApiKey: true })) {
      setTestResult(null);
      setDraft((current) => ({ ...current, apiKey: '' }));
    }
  };

  const patch = (value: Partial<EmbeddingDraft>) => setDraft((current) => ({ ...current, ...value }));
  return { draft, patch, problem, busy, testing, testResult, runTest, submit, clearKey };
}
