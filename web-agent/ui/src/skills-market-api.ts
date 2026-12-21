// ui/src/skills-market-api.ts —— 在线技能市场（ModelScope 技能中心）接口
import { api, apiLong } from './http';

export interface MarketSkillItem {
  id: string;
  name: string;
  description: string;
  downloads: number;
}

export interface MarketSearchResult {
  ok: boolean;
  total: number;
  page: number;
  pageSize: number;
  items: MarketSkillItem[];
}

export const skillsMarketApi = {
  search: (q: string, page = 1, pageSize = 20) =>
    api<MarketSearchResult>(`/api/skills/market/search?q=${encodeURIComponent(q)}&page=${page}&pageSize=${pageSize}`),
  install: (id: string) =>
    apiLong<{ ok: boolean; name: string; files: number; bytes: number }>('/api/skills/market/install', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),
};
