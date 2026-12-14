import type { Dispatch, SetStateAction } from 'react';
import { useState } from 'react';
import { toast } from 'sonner';
import { providersApi } from '../../api';
import type { ProviderDiagnostic, ProviderForm, ProviderInfo, PulledModel } from '../../types';
import { EMPTY } from '../settings-common';
import type { ProviderBusy, ProviderNotice, ProviderTestResult } from './types';

function draftFor(provider: ProviderInfo): ProviderForm {
  return {
    label: provider.label,
    baseUrl: provider.baseUrl,
    apiKey: '',
    model: provider.model,
    protocol: provider.protocol ?? 'openai',
    priceIn: provider.priceIn != null ? String(provider.priceIn) : '',
    priceOut: provider.priceOut != null ? String(provider.priceOut) : '',
  };
}

function useProviderDraft() {
  const [editing, setEditing] = useState<ProviderInfo | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<ProviderForm>(EMPTY);
  const [busy, setBusy] = useState<ProviderBusy>(null);
  const [msg, setMsg] = useState<ProviderNotice | null>(null);
  const [models, setModels] = useState<PulledModel[]>([]);
  const [confirm, setConfirm] = useState<{ text: string; onOk: () => void } | null>(null);
  // 本地网关（Ollama 等）无需 API Key——校验与占位提示随协议切换
  const isLocal = (form.protocol ?? 'openai') === 'ollama';

  const startCreate = () => {
    setCreating(true);
    setEditing(null);
    setForm(EMPTY);
    setMsg(null);
    setModels([]);
  };

  const startEdit = (provider: ProviderInfo) => {
    setEditing(provider);
    setCreating(false);
    setMsg(null);
    setModels([]);
    setForm(draftFor(provider));
  };

  const cancelEdit = () => {
    setCreating(false);
    setEditing(null);
  };

  return {
    editing,
    creating,
    setCreating,
    setEditing,
    form,
    setForm,
    busy,
    setBusy,
    msg,
    setMsg,
    models,
    setModels,
    confirm,
    setConfirm,
    isLocal,
    startCreate,
    startEdit,
    cancelEdit,
  };
}

type ProviderDraft = ReturnType<typeof useProviderDraft>;
type EditorDeps = {
  draft: ProviderDraft;
  onChanged: () => void;
  setTestResult: Dispatch<SetStateAction<Record<string, ProviderTestResult>>>;
};

async function refreshNotice(deps: EditorDeps, ok: boolean, text: string) {
  deps.draft.setMsg({ ok, text });
  setTimeout(() => deps.draft.setMsg(null), 4000);
  if (ok) {
    deps.draft.setCreating(false);
    deps.draft.setEditing(null);
    deps.onChanged();
  }
}

/** 验证密钥（用已存储的 Key 发一次测试请求）：结果联动 provider 健康——
 *  成功清除 authFailed 红标与会话横幅；失败标记失效。 */
async function verifyProviderKey(deps: EditorDeps, id: string, base: string, model: string, protocol?: string) {
  const { draft, onChanged, setTestResult } = deps;
  setTestResult((result) => ({ ...result, [id]: { ok: false, ms: 0, pending: true } }));
  try {
    const response = await providersApi.test({ baseUrl: base, apiKey: '', model, protocol, providerId: id });
    setTestResult((prev) => ({ ...prev, [id]: { ok: response.ok, ms: response.latencyMs ?? 0 } }));
    if (response.ok) draft.setMsg({ ok: true, text: `钥匙可用（往返 ${response.latencyMs ?? 0}ms）——这条线路已恢复` });
    else
      draft.setMsg({
        ok: false,
        text: `钥匙没通过：${response.error ?? '连不上'}${response.authFailed ? '（密钥无效，检查后重新保存）' : ''}`,
      });
  } catch (err) {
    setTestResult((prev) => ({ ...prev, [id]: { ok: false, ms: 0 } }));
    draft.setMsg({ ok: false, text: `验证没做成：${err instanceof Error ? err.message : String(err)}` });
  }
  setTimeout(() => draft.setMsg(null), 6000);
  // 健康状态已变（清除/标记）——刷新列表让红标即时生效
  onChanged();
}

async function saveProvider(deps: EditorDeps) {
  const { draft } = deps;
  const { form, creating, editing, isLocal } = draft;
  if (!form.label.trim() || !form.baseUrl.trim() || !form.model.trim() || (!isLocal && creating && !form.apiKey.trim())) {
    return refreshNotice(deps, false, isLocal ? '名称 / 地址 / 模型必填（本地网关无需 Key）' : '名称 / 地址 / 模型必填，新建时 Key 必填');
  }
  draft.setBusy('save');
  let savedId: string | null = null;
  try {
    if (creating) {
      const provider = await providersApi.create(form);
      savedId = provider.id;
      await refreshNotice(deps, true, '已添加');
    } else if (editing) {
      await providersApi.update(editing.id, { ...form, expectedUpdatedAt: editing.updatedAt });
      savedId = editing.id;
      await refreshNotice(deps, true, '已保存');
    } else {
      return;
    }
  } catch (err) {
    await refreshNotice(deps, false, err instanceof Error ? err.message : String(err));
    draft.setBusy(null);
    return;
  }
  draft.setBusy(null);
  // 保存（尤其是换 key）后立即验证：一次测试请求确认恢复，不等下一条真实消息
  if (savedId) await verifyProviderKey(deps, savedId, form.baseUrl.trim(), form.model.trim(), form.protocol);
}

async function testProvider(deps: EditorDeps) {
  const { draft } = deps;
  const { form, creating, editing, isLocal } = draft;
  if (!form.baseUrl.trim() || !form.model.trim() || (!isLocal && !creating && !form.apiKey.trim() && !editing?.hasKey)) {
    return refreshNotice(deps, false, isLocal ? '请先填写地址 / 模型再测试' : '请先填写地址 / 模型 / Key 再测试');
  }
  draft.setBusy('test');
  try {
    const result = await providersApi.test({
      baseUrl: form.baseUrl.trim(),
      apiKey: form.apiKey.trim(),
      model: form.model.trim(),
      protocol: form.protocol,
      ...(editing ? { providerId: editing.id } : {}),
    });
    if (result.ok) await refreshNotice(deps, true, result.message ?? `连接成功（${result.latencyMs ?? 0}ms）`);
    else await refreshNotice(deps, false, result.error ?? '连接失败');
  } catch (err) {
    await refreshNotice(deps, false, err instanceof Error ? err.message : String(err));
  } finally {
    draft.setBusy(null);
  }
}

function applyPulledModels(deps: EditorDeps, models: PulledModel[]) {
  const { draft } = deps;
  draft.setModels(models);
  // 选中即免手填：模型名 + 价格一并带入表单
  draft.setForm((current) => {
    const pick = models.find((model) => model.id === current.model.trim()) ?? models[0];
    if (!pick) return current;
    return {
      ...current,
      model: pick.id,
      priceIn: current.priceIn?.trim() ? current.priceIn : String(pick.priceIn ?? ''),
      priceOut: current.priceOut?.trim() ? current.priceOut : String(pick.priceOut ?? ''),
    };
  });
}

async function pullProviderModels(deps: EditorDeps) {
  const { draft } = deps;
  const { form, editing, isLocal } = draft;
  if (!form.baseUrl.trim() || (!isLocal && !form.apiKey.trim() && !editing?.hasKey)) {
    return refreshNotice(deps, false, isLocal ? '请先填写 Base URL' : '请先填写 Base URL 与 Key（编辑已保存 Provider 时 Key 可留空）');
  }
  draft.setBusy('pull');
  try {
    // 编辑时传 providerId：后端用已存储的 Key 拉取（前端拿不到明文 Key）
    const result = await providersApi.fetchModels({
      baseUrl: form.baseUrl.trim(),
      apiKey: form.apiKey.trim(),
      protocol: form.protocol,
      ...(editing ? { providerId: editing.id } : {}),
    });
    const list = result.models ?? [];
    applyPulledModels(deps, list);
    const vision = list.filter((model) => model.vision).length;
    draft.setMsg({ ok: true, text: `已拉取 ${list.length} 个模型（其中 ${vision} 个支持视觉）——选择模型即自动带入能力与价格` });
    setTimeout(() => draft.setMsg(null), 6000);
    deps.onChanged();
  } catch (err) {
    await refreshNotice(deps, false, err instanceof Error ? err.message : String(err));
  } finally {
    draft.setBusy(null);
  }
}

function confirmRemoveProvider(deps: EditorDeps, provider: ProviderInfo) {
  deps.draft.setConfirm({
    text: `删除 Provider「${provider.label}」？这把钥匙的配置会一起删掉。`,
    onOk: () => {
      void (async () => {
        try {
          await providersApi.remove(provider.id, provider.updatedAt);
          deps.onChanged();
          toast.success(`「${provider.label}」已经删掉了`);
        } catch (err) {
          toast.error(`没删掉：${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    },
  });
}

export function useProviderEditor(onChanged: () => void, setTestResult: Dispatch<SetStateAction<Record<string, ProviderTestResult>>>) {
  const draft = useProviderDraft();
  const deps = { draft, onChanged, setTestResult };
  return {
    ...draft,
    save: () => saveProvider(deps),
    test: () => testProvider(deps),
    pullModels: () => pullProviderModels(deps),
    remove: (provider: ProviderInfo) => confirmRemoveProvider(deps, provider),
  };
}

async function checkProviderTools(onChanged: () => void, setCheckingId: (id: string | null) => void, provider: ProviderInfo) {
  setCheckingId(provider.id);
  try {
    const result = await providersApi.checkTools(provider.id);
    if (result.status === 'confirmed') toast.success('已确认原生工具调用能力');
    else toast.error(result.reason ?? '本次检测未确认工具调用能力');
    onChanged();
  } catch (error) {
    toast.error(String(error));
  } finally {
    setCheckingId(null);
  }
}

async function toggleProvider(
  onChanged: () => void,
  togglingId: string | null,
  setTogglingId: (id: string | null) => void,
  provider: ProviderInfo,
) {
  if (togglingId) return;
  setTogglingId(provider.id);
  try {
    await providersApi.update(provider.id, { enabled: !provider.enabled, expectedUpdatedAt: provider.updatedAt });
    onChanged();
    toast.success(`「${provider.label}」已${provider.enabled ? '先歇着' : '开始干活'}`);
  } catch (err) {
    toast.error(`「${provider.label}」没切换成功：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    setTogglingId(null);
  }
}

async function runProviderTest(deps: Pick<EditorDeps, 'onChanged' | 'setTestResult'>, pending: boolean, provider: ProviderInfo) {
  if (pending) return;
  const { onChanged, setTestResult } = deps;
  setTestResult((result) => ({ ...result, [provider.id]: { ok: false, ms: 0, pending: true } }));
  try {
    // 传 providerId：后端用已存储的 Key 发起测试（前端拿不到明文 Key），
    // 结果联动健康状态（成功恢复红标消失 / 失败标记失效）
    const result = await providersApi.test({
      baseUrl: provider.baseUrl,
      apiKey: '',
      model: provider.model,
      protocol: provider.protocol,
      providerId: provider.id,
    });
    setTestResult((prev) => ({ ...prev, [provider.id]: { ok: result.ok, ms: result.latencyMs ?? 0 } }));
    if (!result.ok)
      toast.error(`「${provider.label}」没连上：${result.error ?? '说不清原因'}${result.authFailed ? '（这把钥匙无效）' : ''}`);
    else toast.success(`「${provider.label}」钥匙可用（往返 ${result.latencyMs ?? 0}ms）`);
  } catch (err) {
    setTestResult((prev) => ({ ...prev, [provider.id]: { ok: false, ms: 0 } }));
    toast.error(`验证没做成：${err instanceof Error ? err.message : String(err)}`);
  }
  // 红标即时更新（后端已联动健康状态）
  onChanged();
}

async function runProviderDiagnostic(
  setDiagnostics: Dispatch<SetStateAction<Record<string, ProviderDiagnostic | null>>>,
  provider: ProviderInfo,
) {
  try {
    const result = await providersApi.diagnose(provider.id);
    setDiagnostics((prev) => ({ ...prev, [provider.id]: result }));
  } catch (err) {
    toast.error(`诊断失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

export function useProviderHealth(
  onChanged: () => void,
  testResult: Record<string, ProviderTestResult>,
  setTestResult: Dispatch<SetStateAction<Record<string, ProviderTestResult>>>,
) {
  const [diagnostics, setDiagnostics] = useState<Record<string, ProviderDiagnostic | null>>({});
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  return {
    testResult,
    diagnostics,
    checkingId,
    togglingId,
    checkTools: (provider: ProviderInfo) => checkProviderTools(onChanged, setCheckingId, provider),
    toggle: (provider: ProviderInfo) => toggleProvider(onChanged, togglingId, setTogglingId, provider),
    runTest: (provider: ProviderInfo) => runProviderTest({ onChanged, setTestResult }, !!testResult[provider.id]?.pending, provider),
    runDiagnostic: (provider: ProviderInfo) => runProviderDiagnostic(setDiagnostics, provider),
  };
}
