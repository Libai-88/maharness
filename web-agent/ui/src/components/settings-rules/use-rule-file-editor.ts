import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { rulesApi, type RulesView } from '../../api';

const PROJECT_FILES = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', '.maharness/rules/'];

async function persistRuleFile(view: RulesView, scope: 'global' | 'project', file: string, draft: string): Promise<void> {
  if (scope === 'global') {
    const name = file.endsWith('.md') ? file : `${file}.md`;
    const revision = view.ruleFileRevisions.global[name] ?? view.globalFiles.find((f) => f.name === name)?.revision;
    if (!revision) throw new Error('缺少规则文件版本，请刷新后重试');
    await rulesApi.putGlobal(name, draft, revision);
    return;
  }
  const revision = view.ruleFileRevisions.project[file];
  if (!revision) throw new Error('缺少规则文件版本，请刷新后重试');
  await rulesApi.putProject(file, draft, revision);
}

export function useRuleFileEditor(view: RulesView | null, reload: () => Promise<void>) {
  const [scope, setScope] = useState<'global' | 'project'>('project');
  const [file, setFile] = useState('AGENTS.md');
  const [draft, setDraft] = useState('');
  const [tip, setTip] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const initialized = useRef(false);

  useEffect(() => {
    if (!view || initialized.current) return;
    initialized.current = true;
    setDraft(view.projectFiles.find((item) => item.name === 'AGENTS.md' || item.name.endsWith('/AGENTS.md'))?.content ?? '');
  }, [view]);

  const options = scope === 'global' ? (view?.globalFiles ?? []).map((f) => f.name) : PROJECT_FILES;
  const pickFile = (name: string, nextScope = scope) => {
    setFile(name);
    if (nextScope === 'global') setDraft(view?.globalFiles.find((f) => f.name === name)?.content ?? '');
    else setDraft(view?.projectFiles.find((f) => f.name.endsWith(name) || f.name === name)?.content ?? '');
  };
  const save = async () => {
    if (!view || busy) return;
    setBusy(true);
    try {
      await persistRuleFile(view, scope, file, draft);
      await reload();
      setTip('规则已写入并在下一轮对话生效');
      setTimeout(() => setTip(null), 3000);
    } catch (e) {
      toast.error(`规则没保存上：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return { scope, setScope, file, draft, setDraft, tip, busy, options, pickFile, save };
}
