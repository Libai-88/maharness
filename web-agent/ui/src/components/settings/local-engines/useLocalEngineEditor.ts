// ui/src/components/settings/local-engines/useLocalEngineEditor.ts —— 本地引擎新增/编辑/启停/探测状态。
import { useState } from 'react';
import type { LocalEngineConfigWire, LocalEngineProbeResponse, LocalEnginesResponse, LocalEngineWire } from '../../../generated/contracts';
import { localEnginesApi } from '../../../local-engines-api';
import {
  configFromForm,
  emptyEngineForm,
  formFromEngine,
  toEngineConfig,
  type LocalEngineEditing,
  type LocalEngineFormState,
} from './local-engine-form';
import { errorText } from './useLocalEngines';

export interface ProbeState {
  id: string;
  busy: boolean;
  result?: LocalEngineProbeResponse;
}

function replaceEngine(engines: LocalEngineWire[], config: LocalEngineConfigWire, originalId?: string): LocalEngineConfigWire[] {
  const next = engines.map(toEngineConfig);
  if (!originalId) {
    next.push(config);
    return next;
  }
  const index = next.findIndex((engine) => engine.id === originalId);
  if (index >= 0) next[index] = config;
  else next.push(config);
  return next;
}

function useProbeState() {
  const [probe, setProbe] = useState<ProbeState | null>(null);
  const probeEngine = async (engine: LocalEngineWire) => {
    setProbe({ id: engine.id, busy: true });
    try {
      const result = await localEnginesApi.probe(engine.id);
      setProbe({ id: engine.id, busy: false, result });
    } catch (caught) {
      setProbe({
        id: engine.id,
        busy: false,
        result: {
          ok: false,
          engineId: engine.id,
          command: engine.command,
          error: errorText(caught),
          durationMs: 0,
          checkedAt: Date.now(),
        },
      });
    }
  };
  return { probe, probeEngine };
}

export function useLocalEngineEditor(
  data: LocalEnginesResponse | null,
  persist: (engines: LocalEngineConfigWire[], message: string) => Promise<boolean>,
) {
  const [editing, setEditing] = useState<LocalEngineEditing | null>(null);
  const [formError, setFormError] = useState('');
  const { probe, probeEngine } = useProbeState();

  const openCreate = () => {
    setFormError('');
    setEditing({ title: '新增本地引擎', form: emptyEngineForm() });
  };
  const openEdit = (engine: LocalEngineWire) => {
    setFormError('');
    setEditing({ originalId: engine.id, title: `编辑 ${engine.displayName}`, form: formFromEngine(engine) });
  };
  const cancelEdit = () => {
    setEditing(null);
    setFormError('');
  };

  const submit = async (form: LocalEngineFormState) => {
    if (!data || !editing) return;
    setFormError('');
    let config: LocalEngineConfigWire;
    try {
      config = configFromForm(form);
    } catch (caught) {
      setFormError(errorText(caught));
      return;
    }
    const originalId = editing.originalId;
    if (data.engines.some((engine) => engine.id === config.id && engine.id !== originalId)) {
      setFormError(`已存在标识为 ${config.id} 的引擎`);
      return;
    }
    const saved = await persist(replaceEngine(data.engines, config, originalId), originalId ? '本地引擎已更新' : '本地引擎已添加');
    if (saved) {
      setEditing(null);
      setFormError('');
    }
  };

  const toggle = (engine: LocalEngineWire, enabled: boolean) => {
    if (!data) return;
    const next = data.engines.map((item) => (item.id === engine.id ? { ...toEngineConfig(item), enabled } : toEngineConfig(item)));
    void persist(next, enabled ? `已启用 ${engine.displayName}` : `已停用 ${engine.displayName}`);
  };

  return { editing, formError, probe, openCreate, openEdit, cancelEdit, submit, toggle, probeEngine };
}
