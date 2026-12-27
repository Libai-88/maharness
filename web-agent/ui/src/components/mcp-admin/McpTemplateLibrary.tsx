import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Plus, Star, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { mcpAdminApi, type PromptTemplate } from '../../mcp-admin-api';
import { RenderPanel, type TemplateDraft, TemplateEditor } from './TemplateEditorPanel';

type Strategy = 'skip' | 'overwrite' | 'rename';
const EMPTY_DRAFT: TemplateDraft = { title: '', description: '', content: '', tagsText: '' };

async function performSaveDraft(draft: TemplateDraft, reload: () => Promise<void>, onDone: () => void): Promise<void> {
  const payload = {
    title: draft.title,
    description: draft.description,
    content: draft.content,
    tags: draft.tagsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
  if (draft.id) await mcpAdminApi.updateTemplate(draft.id, payload);
  else await mcpAdminApi.createTemplate(payload);
  onDone();
  await reload();
  toast.success(draft.id ? '模板已更新' : '模板已创建');
}

function downloadBundle(bundle: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `mcp-prompt-templates-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function useTemplateActions(reload: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  async function runAction(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return {
    busy,
    saveDraft: (draft: TemplateDraft, onDone: () => void) => void runAction(() => performSaveDraft(draft, reload, onDone)),
    remove: (id: string) =>
      void runAction(async () => {
        await mcpAdminApi.deleteTemplate(id);
        await reload();
        toast.success('模板已删除');
      }),
    exportJson: () =>
      void runAction(async () => {
        downloadBundle(await mcpAdminApi.exportTemplates());
      }),
    importFile: (file: File, strategy: Strategy) =>
      void runAction(async () => {
        const res = await mcpAdminApi.importTemplates(JSON.parse(await file.text()), strategy);
        const s = res.stats;
        toast.success(`导入完成：新增 ${s.added}、覆盖 ${s.overwritten}、跳过 ${s.skipped}、重命名 ${s.renamed}`);
        await reload();
      }),
  };
}

function ToolbarActions({
  strategy,
  setStrategy,
  busy,
  fileRef,
  onImportFile,
  onExport,
}: {
  strategy: Strategy;
  setStrategy: (s: Strategy) => void;
  busy: boolean;
  fileRef: React.RefObject<HTMLInputElement | null>;
  onImportFile: (f: File) => void;
  onExport: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={strategy} onValueChange={(v) => setStrategy(v as Strategy)}>
        <SelectTrigger size="sm" aria-label="导入冲突策略" className="w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="skip">冲突时跳过</SelectItem>
          <SelectItem value="overwrite">冲突时覆盖</SelectItem>
          <SelectItem value="rename">冲突时重命名副本</SelectItem>
        </SelectContent>
      </Select>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        aria-label="选择模板导入文件"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onImportFile(f);
          e.target.value = '';
        }}
      />
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
        <Upload className="size-3.5" />
        导入
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onExport}>
        <Download className="size-3.5" />
        导出
      </Button>
    </div>
  );
}

function TemplateCard({
  t,
  busy,
  renderId,
  onToggleRender,
  onEdit,
  onDelete,
}: {
  t: PromptTemplate;
  busy: boolean;
  renderId: string | null;
  onToggleRender: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 font-medium text-sm">
            {t.favorite ? <Star className="size-3.5 fill-amber-400 text-amber-400" /> : null}
            {t.title}
          </p>
          {t.description ? <p className="mt-0.5 line-clamp-2 text-muted-foreground">{t.description}</p> : null}
        </div>
        <div className="flex shrink-0 gap-1">
          <Button type="button" size="sm" variant="outline" onClick={onToggleRender}>
            渲染
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onEdit}>
            编辑
          </Button>
          <Button type="button" size="icon-sm" variant="ghost" aria-label={`删除模板 ${t.title}`} disabled={busy} onClick={onDelete}>
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>
      <p className="line-clamp-2 rounded bg-muted/40 px-2 py-1.5 font-mono text-[11px] text-muted-foreground">{t.content}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        {t.tags.map((tag) => (
          <Badge key={tag} variant="secondary">
            {tag}
          </Badge>
        ))}
        <span className="ml-auto text-muted-foreground">使用 {t.useCount} 次</span>
      </div>
      {renderId === t.id ? <RenderPanel template={t} onClose={onToggleRender} /> : null}
    </div>
  );
}

export default function McpTemplateLibrary() {
  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<TemplateDraft | null>(null);
  const [renderId, setRenderId] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<Strategy>('skip');
  const fileRef = useRef<HTMLInputElement>(null);
  const reload = useCallback(async () => {
    try {
      const res = await mcpAdminApi.listTemplates();
      setTemplates(Array.isArray(res.templates) ? res.templates : []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  const actions = useTemplateActions(reload);
  const filtered = templates.filter(
    (t) => !query.trim() || `${t.title} ${t.tags.join(' ')} ${t.content}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const ctx = {
    draft,
    busy: actions.busy,
    query,
    filtered,
    renderId,
    strategy,
    fileRef,
    setDraft,
    setQuery,
    setRenderId,
    setStrategy,
    actions,
  };
  return <TemplateLibraryBody {...ctx} />;
}

interface LibBodyCtx {
  draft: TemplateDraft | null;
  busy: boolean;
  query: string;
  filtered: PromptTemplate[];
  renderId: string | null;
  strategy: Strategy;
  fileRef: React.RefObject<HTMLInputElement | null>;
  setDraft: (d: TemplateDraft | null) => void;
  setQuery: (v: string) => void;
  setRenderId: (id: string | null) => void;
  setStrategy: (s: Strategy) => void;
  actions: ReturnType<typeof useTemplateActions>;
}

function TemplateGrid({
  filtered,
  hasDraft,
  busy,
  renderId,
  setDraft,
  setRenderId,
  onDelete,
}: {
  filtered: PromptTemplate[];
  hasDraft: boolean;
  busy: boolean;
  renderId: string | null;
  setDraft: (d: TemplateDraft) => void;
  setRenderId: (id: string | null) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <>
      {filtered.length === 0 && !hasDraft ? (
        <p className="py-4 text-center text-muted-foreground text-xs">还没有匹配的 Prompt 模板。点击「新建模板」沉淀常用提示词。</p>
      ) : null}
      <div className="grid gap-2 md:grid-cols-2">
        {filtered.map((t) => (
          <TemplateCard
            key={t.id}
            t={t}
            busy={busy}
            renderId={renderId}
            onToggleRender={() => setRenderId(renderId === t.id ? null : t.id)}
            onEdit={() =>
              setDraft({ id: t.id, title: t.title, description: t.description, content: t.content, tagsText: t.tags.join(', ') })
            }
            onDelete={() => onDelete(t.id)}
          />
        ))}
      </div>
    </>
  );
}

function TemplateLibraryBody({
  draft,
  busy,
  query,
  filtered,
  renderId,
  strategy,
  fileRef,
  setDraft,
  setQuery,
  setRenderId,
  setStrategy,
  actions,
}: LibBodyCtx) {
  const onImport = (f: File) => actions.importFile(f, strategy);
  const onSave = () => {
    if (draft) actions.saveDraft(draft, () => setDraft(null));
  };
  return (
    <div className="flex flex-col gap-3" data-testid="mcp-template-library">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Input
          className="max-w-xs"
          aria-label="搜索模板"
          placeholder="按标题、标签或内容筛选模板…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <ToolbarActions
            strategy={strategy}
            setStrategy={setStrategy}
            busy={busy}
            fileRef={fileRef}
            onImportFile={onImport}
            onExport={actions.exportJson}
          />
          <Button type="button" size="sm" disabled={busy} onClick={() => setDraft(EMPTY_DRAFT)}>
            <Plus className="size-3.5" />
            新建模板
          </Button>
        </div>
      </div>
      {draft ? <TemplateEditor draft={draft} busy={busy} onChange={setDraft} onSave={onSave} onCancel={() => setDraft(null)} /> : null}
      <TemplateGrid
        filtered={filtered}
        hasDraft={draft !== null}
        busy={busy}
        renderId={renderId}
        setDraft={setDraft}
        setRenderId={setRenderId}
        onDelete={(id) => actions.remove(id)}
      />
    </div>
  );
}
