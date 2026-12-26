// ui/src/local-engines-api.ts —— 本地外部引擎设置 API 客户端。
import { api } from './api';
import type { LocalEngineConfigWire, LocalEngineProbeResponse, LocalEnginesResponse, LocalEngineSaveResponse } from './generated/contracts';

export const localEnginesApi = {
  get: () => api<LocalEnginesResponse>('/api/local-engines'),
  save: (revision: string, engines: LocalEngineConfigWire[]) =>
    api<LocalEngineSaveResponse>('/api/local-engines', {
      method: 'PUT',
      body: JSON.stringify({ revision, engines }),
    }),
  probe: (id: string) =>
    api<LocalEngineProbeResponse>('/api/local-engines/probe', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),
};
