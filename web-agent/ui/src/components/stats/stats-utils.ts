export const format = (value: number | undefined) => (value ?? 0).toLocaleString('zh-CN');

export const percent = (value: number | undefined) => `${(value ?? 0).toFixed(1)}%`;

export const clampPercent = (value: number | null | undefined) => Math.min(100, Math.max(0, value ?? 0));

export const formatTurns = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1));

export function formatBytes(value: number | undefined): string {
  const bytes = Number.isFinite(value) && (value ?? 0) > 0 ? (value ?? 0) : 0;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function usageTone(usage: number): 'ok' | 'warn' | 'danger' {
  if (usage > 90) return 'danger';
  if (usage > 70) return 'warn';
  return 'ok';
}
