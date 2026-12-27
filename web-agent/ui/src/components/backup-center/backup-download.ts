// ui/src/components/backup-center/backup-download.ts —— 备份文件浏览器下载触发（延迟回收 Blob URL）。
export function triggerBackupDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 与全站导出保持一致：给下载启动留足时间，全量并发时不提前回收导致 download 事件丢失。
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
