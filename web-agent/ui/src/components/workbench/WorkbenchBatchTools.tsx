import { useCallback, useEffect, useState } from 'react';
import { Archive, Layers, Network } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { WorkbenchProject } from '../../workbench-api';
import { workbenchGovApi, type ItemTemplate } from '../../utils/wave55-api';

interface ItemOption {
  id: string;
  title: string;
  revision: number;
}

function ArchiveSection({ projects, onDone }: { projects: WorkbenchProject[]; onDone: () => Promise<void> }) {
  const activeProjects = projects.filter((p) => p.status !== 'done');
  const [projectId, setProjectId] = useState('');
  const [archiveItems, setArchiveItems] = useState(true);
  useEffect(() => {
    if (!projectId && activeProjects[0]) setProjectId(activeProjects[0].id);
  }, [activeProjects, projectId]);
  const submit = async () => {
    if (!projectId) return;
    try {
      const r = await workbenchGovApi.archiveProject(projectId, archiveItems);
      toast.success(`项目已归档，联动归档 ${r.archivedCount} 个子任务`);
      await onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="flex flex-col gap-2" data-testid="wb-archive-section">
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <Archive className="size-3.5" /> 项目归档保护
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
          aria-label="选择归档项目"
          data-testid="wb-archive-project"
        >
          {activeProjects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={archiveItems}
            onChange={(e) => setArchiveItems(e.target.checked)}
            data-testid="wb-archive-cascade"
          />
          联动归档子任务
        </label>
        <Button size="sm" variant="outline" disabled={!projectId} onClick={() => void submit()} data-testid="wb-archive-submit">
          归档项目
        </Button>
      </div>
    </div>
  );
}

function TemplateCreateForm({ items, timeZone, onCreated }: { items: ItemOption[]; timeZone: string; onCreated: () => Promise<void> }) {
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const toggle = (id: string) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const create = async () => {
    await workbenchGovApi.createTemplateFromItems(name.trim(), selected, timeZone);
    setName('');
    setSelected([]);
    await onCreated();
    toast.success('已从所选事项提取模板（保留依赖拓扑）');
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="max-h-24 overflow-y-auto rounded-md border border-border/60 p-2 text-xs">
        {items.slice(0, 20).map((it) => (
          <label key={it.id} className="mr-3 inline-flex items-center gap-1 py-0.5">
            <input type="checkbox" checked={selected.includes(it.id)} onChange={() => toggle(it.id)} data-testid={`wb-tpl-pick-${it.id}`} />
            {it.title}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="h-8 w-44 text-xs"
          placeholder="新模板名称"
          value={name}
          onChange={(e) => setName(e.target.value)}
          data-testid="wb-tpl-name"
        />
        <Button
          size="sm"
          variant="outline"
          disabled={!name.trim() || !selected.length}
          onClick={() => void create().catch((e: unknown) => toast.error(String(e)))}
          data-testid="wb-tpl-create"
        >
          提取模板
        </Button>
      </div>
    </div>
  );
}

function TemplateList({ templates, onDone }: { templates: ItemTemplate[]; onDone: () => Promise<void> }) {
  const apply = async (id: string) => {
    const r = await workbenchGovApi.applyTemplate(id);
    await onDone();
    toast.success(`已按模板实例化 ${r.items.length} 个新事项`);
  };
  return (
    <div className="flex flex-wrap gap-2 text-xs">
      {templates.map((t) => (
        <div key={t.id} className="flex items-center gap-2 rounded-md bg-muted/40 px-2 py-1">
          <span>
            {t.name}（{t.tasks.length} 步）
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-xs"
            onClick={() => void apply(t.id).catch((e: unknown) => toast.error(String(e)))}
            data-testid={`wb-tpl-apply-${t.id}`}
          >
            实例化
          </Button>
        </div>
      ))}
    </div>
  );
}

function TemplateSection({ items, onDone }: { items: ItemOption[]; onDone: () => Promise<void> }) {
  const [templates, setTemplates] = useState<ItemTemplate[]>([]);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const load = useCallback(async () => {
    try {
      const res = await workbenchGovApi.templates();
      setTemplates(Array.isArray(res?.templates) ? res.templates : []);
    } catch {
      setTemplates([]);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <div className="flex flex-col gap-2" data-testid="wb-template-section">
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <Layers className="size-3.5" /> 事项模板（保留依赖顺序）
      </div>
      <TemplateCreateForm items={items} timeZone={timeZone} onCreated={load} />
      <TemplateList templates={templates} onDone={onDone} />
    </div>
  );
}

function BatchDepSection({ items, onDone }: { items: ItemOption[]; onDone: () => Promise<void> }) {
  const [targetId, setTargetId] = useState('');
  const [blockerId, setBlockerId] = useState('');
  useEffect(() => {
    if (!targetId && items[0]) setTargetId(items[0].id);
  }, [items, targetId]);
  const submit = async () => {
    const target = items.find((i) => i.id === targetId);
    if (!target) return;
    try {
      await workbenchGovApi.batchItems([{ id: target.id, revision: target.revision, addBlockers: blockerId ? [blockerId] : [] }]);
      await onDone();
      toast.success('依赖关系已更新（已通过全图无环预检）');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="flex flex-col gap-2" data-testid="wb-batch-dep-section">
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <Network className="size-3.5" /> 前置依赖编辑（原子防环）
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          value={targetId}
          onChange={(e) => setTargetId(e.target.value)}
          aria-label="目标任务"
          data-testid="wb-dep-target"
        >
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.title}
            </option>
          ))}
        </select>
        <select
          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
          value={blockerId}
          onChange={(e) => setBlockerId(e.target.value)}
          aria-label="前置任务"
          data-testid="wb-dep-blocker"
        >
          <option value="">选择前置任务</option>
          {items
            .filter((i) => i.id !== targetId)
            .map((i) => (
              <option key={i.id} value={i.id}>
                {i.title}
              </option>
            ))}
        </select>
        <Button size="sm" variant="outline" disabled={!targetId || !blockerId} onClick={() => void submit()} data-testid="wb-dep-submit">
          提交
        </Button>
      </div>
    </div>
  );
}

export default function WorkbenchBatchTools({ projects }: { projects: WorkbenchProject[] }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ItemOption[]>([]);
  const loadItems = useCallback(async () => {
    try {
      const res = await api<{ items: ItemOption[] }>('/api/items');
      setItems(Array.isArray(res?.items) ? res.items : []);
    } catch {
      setItems([]);
    }
  }, []);
  useEffect(() => {
    if (open) void loadItems();
  }, [open, loadItems]);
  return (
    <section className="rounded-xl border border-border bg-card/50 p-4" data-testid="workbench-batch-tools">
      <button
        type="button"
        className="text-sm font-semibold"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        data-testid="wb-batch-tools-toggle"
      >
        {open ? '▾' : '▸'} 归档、依赖与事项模板工具
      </button>
      {open ? (
        <div className="mt-4 grid gap-5 lg:grid-cols-3">
          <ArchiveSection projects={projects} onDone={loadItems} />
          <TemplateSection items={items} onDone={loadItems} />
          <BatchDepSection items={items} onDone={loadItems} />
        </div>
      ) : null}
    </section>
  );
}
