import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { rulesApi, type PolicyDryRunView, type RulesView } from '../../api';

function newPolicyRule() {
  return {
    id: `rule-${Date.now().toString(36)}`,
    effect: 'allow',
    tool: 'powershell_execute',
    argPattern: 'npm run test',
    reason: '测试命令免审批',
    enabled: true,
  };
}

export function usePolicyDraft(view: RulesView | null) {
  const [policyDraft, setPolicyDraft] = useState<RulesView['policy'] | null>(null);
  const [policyPreview, setPolicyPreview] = useState<PolicyDryRunView | null>(null);

  const togglePolicy = (idx: number, patch: Record<string, unknown>) => {
    if (!view) return;
    const next = (policyDraft ?? view.policy).map((r, i) => (i === idx ? { ...r, ...patch } : r));
    setPolicyDraft(next as RulesView['policy']);
    setPolicyPreview(null);
  };
  const addPolicy = () => {
    if (!view) return;
    setPolicyDraft([...(policyDraft ?? view.policy), newPolicyRule()] as RulesView['policy']);
    setPolicyPreview(null);
  };
  const removePolicy = (idx: number) => {
    if (!view) return;
    setPolicyDraft((policyDraft ?? view.policy).filter((_, i) => i !== idx) as RulesView['policy']);
    setPolicyPreview(null);
  };
  const resetPolicy = useCallback(() => {
    setPolicyDraft(null);
    setPolicyPreview(null);
  }, []);

  return { policyDraft, setPolicyDraft, policyPreview, setPolicyPreview, togglePolicy, addPolicy, removePolicy, resetPolicy };
}

export function usePolicyActions(
  view: RulesView | null,
  scope: 'global' | 'project',
  policyDraft: RulesView['policy'] | null,
  setPolicyDraft: (value: RulesView['policy'] | null) => void,
  setPolicyPreview: (value: PolicyDryRunView | null) => void,
  reload: () => Promise<void>,
) {
  const [policyBusy, setPolicyBusy] = useState(false);
  const previewPolicy = async () => {
    if (!view || policyBusy) return;
    setPolicyBusy(true);
    try {
      setPolicyPreview(await rulesApi.dryRun(scope, policyDraft ?? view.policy));
    } catch (e) {
      toast.error(`策略演练失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPolicyBusy(false);
    }
  };
  const savePolicy = async () => {
    if (!view || !policyDraft || policyBusy) return;
    setPolicyBusy(true);
    try {
      const r = await rulesApi.putPolicy(scope, policyDraft, view.policyRevisions[scope]);
      if (!r.ok) {
        toast.error(r.error ?? '策略没保存上');
        return;
      }
      await reload();
      setPolicyDraft(null);
      setPolicyPreview(null);
      toast.success('策略已保存');
    } catch (e) {
      toast.error(`策略没保存上：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPolicyBusy(false);
    }
  };
  return { policyBusy, previewPolicy, savePolicy };
}
