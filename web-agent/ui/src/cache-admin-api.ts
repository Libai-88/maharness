import { api } from './api';
import type { CacheCapabilityOverrideInfo, CacheHintRouteInfo, CacheProfilePreviewInfo } from './types';

/** 降级记忆观测/清除接口（与 api.ts 分文件保持其行数基线）。 */
export const cacheHintsApi = {
  list: () => api<{ hints: CacheHintRouteInfo[] }>('/api/cache/hints'),
  clear: (providerId?: string, model?: string) => {
    const query = providerId && model ? `?provider=${encodeURIComponent(providerId)}&model=${encodeURIComponent(model)}` : '';
    return api<{ ok: boolean; hints: CacheHintRouteInfo[] }>(`/api/cache/hints${query}`, { method: 'DELETE' });
  },
};

/** 模型缓存画像保存与无副作用预览接口。 */
export const modelCacheProfileApi = {
  preview: (id: string, modelId: string, cacheProfile: CacheCapabilityOverrideInfo | null) =>
    api<{ ok: boolean; cacheProfile?: CacheCapabilityOverrideInfo | null; effectiveProfile: CacheProfilePreviewInfo }>(
      `/api/providers/${encodeURIComponent(id)}/cache-profile/preview?model=${encodeURIComponent(modelId)}`,
      { method: 'POST', body: JSON.stringify({ cacheProfile }) },
    ),
  save: (id: string, modelId: string, body: Record<string, unknown>) =>
    api<{ ok: boolean; cacheProfile?: CacheCapabilityOverrideInfo | null; effectiveProfile?: CacheProfilePreviewInfo }>(
      `/api/providers/${encodeURIComponent(id)}/models?model=${encodeURIComponent(modelId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
};
