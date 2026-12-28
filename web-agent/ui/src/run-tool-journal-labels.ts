// ui/src/run-tool-journal-labels.ts —— 工具执行记录筛选/展示使用的标签常量。
export const TOOL_SIDE_EFFECT_LABELS: Record<string, string> = {
  none: '无副作用',
  read: '只读',
  write: '写入',
  external: '外部调用',
  irreversible: '不可逆',
};

export const TOOL_OUTCOME_LABELS: Record<string, string> = {
  none: '无副作用',
  not_started: '未开始',
  applied: '已发生',
  unknown: '未知',
};

export const TOOL_FAILURE_OUTCOME_LABELS: Record<string, string> = {
  not_started: '未开始',
  applied: '已发生',
  unknown: '未知',
};

export const TOOL_JOURNAL_SORT_LABELS: Record<'order' | 'started-desc' | 'started-asc' | 'duration-desc' | 'duration-asc', string> = {
  order: '默认顺序',
  'started-desc': '最新开始',
  'started-asc': '最早开始',
  'duration-desc': '耗时最长',
  'duration-asc': '耗时最短',
};

export const TOOL_JOURNAL_STATUS_ORDER = ['succeeded', 'failed', 'started', 'unknown'] as const;
