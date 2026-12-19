import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { rulesApi, type RulesView } from '../api';
import { Notice, SettingsHeading } from './settings-common';
import { Skeleton } from '@/components/ui/skeleton';
import RuleFileCard from './settings-rules/RuleFileCard';
import RulePolicyCard from './settings-rules/RulePolicyCard';
import { useRuleFileEditor } from './settings-rules/use-rule-file-editor';
import { usePolicyActions, usePolicyDraft } from './settings-rules/use-rule-policy';

type Scope = 'global' | 'project';

function switchScope(
  next: Scope,
  view: RulesView,
  deps: { setScope: (scope: Scope) => void; resetPolicy: () => void; pickFile: (name: string, scope?: Scope) => void },
) {
  deps.setScope(next);
  deps.resetPolicy();
  deps.pickFile(next === 'global' ? (view.globalFiles[0]?.name ?? 'maharness.md') : 'AGENTS.md', next);
}

function PolicyDetails({
  scope,
  view,
  policy,
  actions,
}: {
  scope: Scope;
  view: RulesView;
  policy: ReturnType<typeof usePolicyDraft>;
  actions: ReturnType<typeof usePolicyActions>;
}) {
  return (
    <details className="settings-policy-details" data-testid="rule-policy-advanced">
      <summary className="cursor-pointer select-none rounded-lg border border-border/70 bg-secondary/15 px-3 py-2 text-sm text-muted-foreground">
        审批策略（高级）：按工具配置 allow / deny / 需审批
      </summary>
      <div className="pt-3">
        <RulePolicyCard
          scope={scope}
          policy={policy.policyDraft ?? view.policy}
          dirty={policy.policyDraft !== null}
          preview={policy.policyPreview}
          busy={actions.policyBusy}
          togglePolicy={policy.togglePolicy}
          addPolicy={policy.addPolicy}
          removePolicy={policy.removePolicy}
          previewPolicy={actions.previewPolicy}
          savePolicy={actions.savePolicy}
        />
      </div>
    </details>
  );
}

export default function SettingsRulesSection() {
  const [view, setView] = useState<RulesView | null>(null);
  const load = useCallback(async () => {
    try {
      setView(await rulesApi.get());
    } catch (e) {
      toast.error(`规则没读到：${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const files = useRuleFileEditor(view, load);
  const policy = usePolicyDraft(view);
  const actions = usePolicyActions(view, files.scope, policy.policyDraft, policy.setPolicyDraft, policy.setPolicyPreview, load);
  if (!view) {
    return (
      <div className="flex flex-col gap-4" role="status" aria-label="读取规则中" aria-busy="true">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  const changeScope = (next: Scope) =>
    switchScope(next, view, { setScope: files.setScope, pickFile: files.pickFile, resetPolicy: policy.resetPolicy });

  return (
    <>
      <SettingsHeading index="04.2" title="用户规则" description="规则文件随工作区自动重读，可使用 Git 管理版本。" />
      {files.tip && <Notice>{files.tip}</Notice>}
      {view.errors.length > 0 && <Notice ok={false}>策略文件问题：{view.errors.join('；')}</Notice>}
      <RuleFileCard
        view={view}
        scope={files.scope}
        file={files.file}
        draft={files.draft}
        busy={files.busy}
        options={files.options}
        setDraft={files.setDraft}
        pickFile={files.pickFile}
        onScopeChange={changeScope}
        save={files.save}
      />
      <PolicyDetails scope={files.scope} view={view} policy={policy} actions={actions} />
    </>
  );
}
