import { toast } from 'sonner';
import type {
  MemoryCandidateAnalyzeResponseWire,
  MemoryExtractResultWire,
  MemoryForgetScanResponseWire,
  MemoryGovernancePolicyWire,
  MemoryPromotionResultWire,
} from '@/generated/contracts';
import { memoryGovernanceApi } from '@/memory-governance-api';
import type { MemoryEmbeddingPatchInput, MemoryExtractRequest, MemoryForgetScanInput } from '@/memory-governance-api';
import type { MemoryAdminState } from './useMemoryAdmin';

function extractToast(result: MemoryExtractResultWire): void {
  const { created, updated, skipped, promoted, conflicts } = result.counts;
  const extra = [promoted > 0 ? `自动晋升 ${promoted} 条` : '', conflicts > 0 ? `${conflicts} 条存在语义冲突` : ''].filter(Boolean);
  toast.success(`抽取完成：新增 ${created} 条 · 更新 ${updated} 条 · 跳过 ${skipped} 段${extra.length ? ` · ${extra.join(' · ')}` : ''}`);
}

function promotionToast(result: MemoryPromotionResultWire): void {
  if (result.outcome === 'duplicate') {
    toast.success('与已有长期记忆重复，已合并证据并标记为重复');
    return;
  }
  if (result.outcome === 'conflict') {
    toast.warning('检测到语义冲突，候选保持待审，请先处理冲突');
    return;
  }
  toast.success(result.conflicts.length > 0 ? `已晋升为长期记忆，并标记 ${result.conflicts.length} 处潜在冲突` : '已晋升为长期记忆');
}

function useCandidateActions(admin: MemoryAdminState) {
  const extract = async (input: MemoryExtractRequest): Promise<boolean> => {
    let result: MemoryExtractResultWire | undefined;
    const ok = await admin.run(async () => {
      result = await memoryGovernanceApi.extract(input);
    });
    if (ok && result) extractToast(result);
    return ok;
  };

  const analyze = async (): Promise<boolean> => {
    let result: MemoryCandidateAnalyzeResponseWire | undefined;
    const ok = await admin.run(async () => {
      result = await memoryGovernanceApi.analyzeCandidates();
    });
    if (ok && result) toast.success(`已分析 ${result.analyzed} 条待审候选，${result.conflicts} 条存在语义冲突`);
    return ok;
  };

  const promote = async (id: string): Promise<boolean> => {
    let result: MemoryPromotionResultWire | undefined;
    const ok = await admin.run(async () => {
      result = await memoryGovernanceApi.promote(id);
    });
    if (ok && result) promotionToast(result);
    return ok;
  };

  const reject = async (id: string, reason?: string): Promise<boolean> => {
    const ok = await admin.run(() => memoryGovernanceApi.reject(id, reason));
    if (ok) toast.success('已拒绝该候选记忆');
    return ok;
  };

  return { extract, analyze, promote, reject };
}

function useForgetActions(admin: MemoryAdminState) {
  const scanForget = async (input: MemoryForgetScanInput): Promise<boolean> => {
    let result: MemoryForgetScanResponseWire | undefined;
    const ok = await admin.run(async () => {
      result = await memoryGovernanceApi.scanForgetQueue(input);
    });
    if (ok && result) toast.success(`扫描完成：新增 ${result.created} 项，更新 ${result.updated} 项`);
    return ok;
  };

  const keepForget = async (id: string, snoozeDays = 30): Promise<boolean> => {
    const ok = await admin.run(() => memoryGovernanceApi.keepForgetItem(id, { snoozeDays }));
    if (ok) toast.success(`已保留该记忆，${snoozeDays} 天后再次复审`);
    return ok;
  };

  const forgetItem = async (id: string): Promise<boolean> => {
    const ok = await admin.run(() => memoryGovernanceApi.forgetItem(id));
    if (ok) toast.success('已遗忘并撤回该记忆，可在长期记忆列表中恢复');
    return ok;
  };

  return { scanForget, keepForget, forgetItem };
}

function usePolicyActions(admin: MemoryAdminState) {
  const updatePolicy = async (patch: Partial<MemoryGovernancePolicyWire>): Promise<boolean> => {
    const ok = await admin.run(() => memoryGovernanceApi.updatePolicy(patch));
    if (ok) toast.success('记忆治理策略已保存');
    return ok;
  };

  const saveEmbedding = async (patch: MemoryEmbeddingPatchInput): Promise<boolean> => {
    const ok = await admin.run(() => memoryGovernanceApi.updateEmbedding(patch));
    if (ok) toast.success('本地 Embedding 配置已保存');
    return ok;
  };

  return { updatePolicy, saveEmbedding };
}

export function useMemoryGovernanceActions(admin: MemoryAdminState) {
  return {
    ...useCandidateActions(admin),
    ...useForgetActions(admin),
    ...usePolicyActions(admin),
  };
}

export type MemoryGovernanceUi = ReturnType<typeof useMemoryGovernanceActions>;
