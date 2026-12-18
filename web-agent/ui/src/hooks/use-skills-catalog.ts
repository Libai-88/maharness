/**
 * ui/src/hooks/use-skills-catalog.ts —— 技能页目录数据（已安装/市场/锁文件/用量/提案）
 *
 * 从 SkillsView 拆出：按工作区加载 + 请求序号防竞态 + 加载状态，
 * 让视图只负责选择、搜索和展示。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { evolveApi, skillsApi } from '../api';
import type { LockSkill, LockValidation, SkillInfo, SkillProposal, SkillUsageRow } from '../types';

export function useSkillsCatalog(workspaceId?: string) {
  const [installed, setInstalled] = useState<SkillInfo[]>([]);
  const [market, setMarket] = useState<{ name: string; description: string }[]>([]);
  const [lock, setLock] = useState<LockSkill[]>([]);
  const [lockFile, setLockFile] = useState<string | null>(null);
  const [lockValidation, setLockValidation] = useState<LockValidation | null>(null);
  const [usage, setUsage] = useState<Record<string, SkillUsageRow>>({});
  const [proposals, setProposals] = useState<SkillProposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadRequest = useRef(0);
  const load = useCallback(async () => {
    const requestId = ++loadRequest.current;
    try {
      const [result, locked, used, evolved] = await Promise.all([
        skillsApi.list(workspaceId),
        skillsApi.lock(workspaceId).catch(() => ({ file: null, count: 0, skills: [] as LockSkill[], validation: undefined })),
        skillsApi.usage().catch(() => ({ usage: {} as Record<string, SkillUsageRow> })),
        evolveApi.list().catch(() => ({ proposals: [] as SkillProposal[] })),
      ]);
      if (requestId !== loadRequest.current) return;
      setInstalled(result.installed);
      setMarket(result.market);
      setLock(locked.skills ?? []);
      setLockFile(locked.file ?? null);
      setLockValidation(locked.validation ?? null);
      setUsage(used.usage ?? {});
      setProposals((evolved.proposals ?? []).filter((proposal) => proposal.status === 'pending'));
      setError(null);
    } catch (err) {
      if (requestId !== loadRequest.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestId === loadRequest.current) setLoading(false);
    }
  }, [workspaceId]);
  useEffect(() => {
    setLoading(true);
    void load();
    return () => {
      loadRequest.current++;
    };
  }, [load]);
  return { installed, market, lock, lockFile, lockValidation, usage, proposals, loading, error, load, setProposals };
}
