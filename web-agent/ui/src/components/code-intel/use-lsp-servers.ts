// ui/src/components/code-intel/use-lsp-servers.ts —— LSP 配置面板的数据/编辑/测试/删除状态编排。
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { LspHandshakeResponse, LspPresetWire, LspServerConfigWire } from '../../generated/contracts';
import { lspServersApi, type LspServersListResponse } from '../../lsp-servers-api';
import { draftFromServer, draftToServer, emptyDraft, type LspServerDraft } from './lsp-draft';

export interface EditingState {
  original?: string;
  draft: LspServerDraft;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function presetDraft(preset: LspPresetWire, servers: LspServerConfigWire[]): LspServerDraft {
  const existing = new Set(servers.map((server) => server.name));
  let name = preset.id;
  let suffix = 2;
  while (existing.has(name)) name = `${preset.id}-${suffix++}`;
  return {
    name,
    command: preset.command,
    argsText: preset.args.join('\n'),
    extensionsText: preset.extensions.join(', '),
    optionsText: '',
  };
}

function useLspServersQuery() {
  const [data, setData] = useState<LspServersListResponse | null>(null);
  const [presets, setPresets] = useState<LspPresetWire[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refresh = useCallback(async (): Promise<LspServersListResponse | null> => {
    try {
      const next = await lspServersApi.list();
      setData(next);
      setError('');
      return next;
    } catch (caught) {
      setError(errorText(caught));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    void lspServersApi
      .presets()
      .then((response) => setPresets(Array.isArray(response.presets) ? response.presets : []))
      .catch(() => undefined);
  }, [refresh]);
  return { data, presets, loading, busy, setBusy, error, setError, refresh };
}

interface MutationDeps {
  data: LspServersListResponse | null;
  refresh: () => Promise<LspServersListResponse | null>;
  setBusy: (busy: boolean) => void;
  setError: (text: string) => void;
}

async function persistServers(deps: MutationDeps, servers: LspServerConfigWire[], message: string): Promise<boolean> {
  if (!deps.data) return false;
  deps.setBusy(true);
  deps.setError('');
  try {
    await lspServersApi.save(deps.data.revision, servers);
    await deps.refresh();
    toast.success(message);
    return true;
  } catch (caught) {
    const text = errorText(caught);
    toast.error(text);
    await deps.refresh();
    deps.setError(text);
    return false;
  } finally {
    deps.setBusy(false);
  }
}

function prepareSave(
  editing: EditingState,
  data: LspServersListResponse,
): { error: string } | { server: LspServerConfigWire; next: LspServerConfigWire[] } {
  const parsed = draftToServer(editing.draft);
  if ('error' in parsed) return { error: parsed.error };
  const servers = data.servers;
  if (!editing.original && servers.some((server) => server.name === parsed.server.name)) {
    return { error: `名称已存在：${parsed.server.name}` };
  }
  const next = editing.original
    ? servers.map((server) => (server.name === editing.original ? parsed.server : server))
    : [...servers, parsed.server];
  return { server: parsed.server, next };
}

function useLspEditorState() {
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [draftError, setDraftError] = useState('');
  const [draftResult, setDraftResult] = useState<LspHandshakeResponse | null>(null);
  const reset = () => {
    setDraftError('');
    setDraftResult(null);
  };
  const openCreate = () => {
    setEditing({ draft: emptyDraft() });
    reset();
  };
  const openEdit = (server: LspServerConfigWire) => {
    setEditing({ original: server.name, draft: draftFromServer(server) });
    reset();
  };
  const openPreset = (preset: LspPresetWire, servers: LspServerConfigWire[]) => {
    setEditing({ draft: presetDraft(preset, servers) });
    reset();
  };
  const changeDraft = (draft: LspServerDraft) => {
    setEditing((prev) => (prev ? { ...prev, draft } : prev));
    setDraftError('');
  };
  const cancel = () => {
    setEditing(null);
    reset();
  };
  return {
    editing,
    setEditing,
    draftError,
    setDraftError,
    draftResult,
    setDraftResult,
    openCreate,
    openEdit,
    openPreset,
    changeDraft,
    cancel,
  };
}

interface DraftActionDeps {
  data: LspServersListResponse | null;
  editing: EditingState | null;
  setEditing: (editing: EditingState | null) => void;
  setDraftError: (text: string) => void;
  setDraftResult: (result: LspHandshakeResponse | null) => void;
  persist: (servers: LspServerConfigWire[], message: string) => Promise<boolean>;
}

function useLspDraftActions(deps: DraftActionDeps) {
  const { editing, setEditing, setDraftError, setDraftResult, data, persist } = deps;
  const [testingDraft, setTestingDraft] = useState(false);
  const saveDraft = async () => {
    if (!editing || !data) return;
    const prepared = prepareSave(editing, data);
    if ('error' in prepared) {
      setDraftError(prepared.error);
      return;
    }
    if (await persist(prepared.next, `已保存 language server ${prepared.server.name}`)) {
      setEditing(null);
      setDraftError('');
      setDraftResult(null);
    }
  };
  const testDraft = async () => {
    if (!editing) return;
    const parsed = draftToServer(editing.draft);
    if ('error' in parsed) {
      setDraftError(parsed.error);
      return;
    }
    setDraftError('');
    setTestingDraft(true);
    try {
      const { name, ...rest } = parsed.server;
      setDraftResult(await lspServersApi.test({ name, server: rest }));
    } catch (caught) {
      setDraftError(errorText(caught));
    } finally {
      setTestingDraft(false);
    }
  };
  return { testingDraft, saveDraft, testDraft };
}

function useSavedTests(setError: (text: string) => void) {
  const [results, setResults] = useState<Record<string, LspHandshakeResponse>>({});
  const [testingKey, setTestingKey] = useState('');
  const testSaved = async (name: string) => {
    setTestingKey(`saved:${name}`);
    try {
      const result = await lspServersApi.test({ name });
      setResults((prev) => ({ ...prev, [name]: result }));
    } catch (caught) {
      const text = errorText(caught);
      setError(text);
      toast.error(text);
    } finally {
      setTestingKey('');
    }
  };
  return { results, testingKey, testSaved };
}

function useServerDelete(deps: MutationDeps) {
  const [pendingDelete, setPendingDelete] = useState<LspServerConfigWire | null>(null);
  const confirmDelete = async () => {
    if (!deps.data || !pendingDelete) return;
    deps.setBusy(true);
    deps.setError('');
    try {
      await lspServersApi.remove(pendingDelete.name, deps.data.revision);
      await deps.refresh();
      toast.success(`已删除 language server ${pendingDelete.name}`);
      setPendingDelete(null);
    } catch (caught) {
      const text = errorText(caught);
      toast.error(text);
      await deps.refresh();
      deps.setError(text);
    } finally {
      deps.setBusy(false);
    }
  };
  return { pendingDelete, setPendingDelete, confirmDelete };
}

export function useLspServersController() {
  const query = useLspServersQuery();
  const editor = useLspEditorState();
  const mutation: MutationDeps = { data: query.data, refresh: query.refresh, setBusy: query.setBusy, setError: query.setError };
  const persist = (servers: LspServerConfigWire[], message: string) => persistServers(mutation, servers, message);
  const draftActions = useLspDraftActions({
    data: query.data,
    editing: editor.editing,
    setEditing: editor.setEditing,
    setDraftError: editor.setDraftError,
    setDraftResult: editor.setDraftResult,
    persist,
  });
  const savedTests = useSavedTests(query.setError);
  const deletion = useServerDelete(mutation);
  return {
    ...query,
    ...editor,
    ...draftActions,
    ...savedTests,
    ...deletion,
    openPreset: (preset: LspPresetWire) => editor.openPreset(preset, query.data?.servers ?? []),
  };
}
