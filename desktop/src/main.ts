import { invoke } from "@tauri-apps/api/core";

interface DesktopStatus {
  state: "starting" | "ready" | "suspended" | "error";
  detail: string;
  url: string | null;
  logPath: string;
  dataDir: string;
}

const stage = document.querySelector<HTMLElement>("#stage");
const statusTitle = document.querySelector<HTMLElement>("#status-title");
const statusDetail = document.querySelector<HTMLElement>("#status-detail");
const errorPanel = document.querySelector<HTMLElement>("#error-panel");
const errorDetail = document.querySelector<HTMLElement>("#error-detail");
const logPath = document.querySelector<HTMLElement>("#log-path");
const retryBtn = document.querySelector<HTMLButtonElement>("#retry-btn");
const logsBtn = document.querySelector<HTMLButtonElement>("#logs-btn");

function render(status: DesktopStatus): void {
  if (statusTitle) {
    statusTitle.textContent =
      status.state === "ready" ? "本地服务已就绪" : status.state === "error" ? "本地服务未能启动" : "正在启动本地服务";
  }
  if (statusDetail) statusDetail.textContent = status.detail;
  if (logPath) logPath.textContent = status.logPath ? `日志：${status.logPath}` : "";
  if (stage) stage.dataset.state = status.state;
  if (status.state === "error") {
    if (errorPanel) errorPanel.hidden = false;
    if (errorDetail) errorDetail.textContent = status.detail;
  } else if (errorPanel) {
    errorPanel.hidden = true;
  }
}

async function refresh(): Promise<void> {
  try {
    const status = await invoke<DesktopStatus>("desktop_status");
    render(status);
    if (status.state === "error") return;
  } catch (error) {
    if (statusDetail) statusDetail.textContent = String(error);
  }
  window.setTimeout(refresh, 400);
}

window.addEventListener("DOMContentLoaded", () => {
  retryBtn?.addEventListener("click", async () => {
    if (errorPanel) errorPanel.hidden = true;
    if (stage) stage.dataset.state = "starting";
    if (statusTitle) statusTitle.textContent = "正在启动本地服务";
    if (statusDetail) statusDetail.textContent = "正在重试启动 maharness 内核…";
    await invoke("desktop_retry_start");
  });
  logsBtn?.addEventListener("click", () => {
    void invoke("desktop_open_logs");
  });
  requestAnimationFrame(() => {
    void invoke("desktop_trace_mark", { label: "splash-first-frame" }).catch(() => undefined);
  });
  void refresh();
});
