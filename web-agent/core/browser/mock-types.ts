/** 浏览器网络 mock 规则结构（page.ts 与 evidence.ts 共用，避免 page.ts 导出数超限）。 */
export interface BrowserMockRule {
  id: string;
  urlPattern: string;
  method?: string;
  status?: number;
  contentType?: string;
  body?: string;
  headers?: Record<string, string>;
  delayMs?: number;
  abort?: 'aborted' | 'failed' | 'timedout';
  enabled: boolean;
  hits?: number;
}
