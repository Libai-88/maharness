/**
 * evals/model-health.ts —— 在线评测前置模型健康探针与基础设施错误判定
 * 防 Wave 6.5 事故重演：网关进程在线（/v1/models 200）不代表上游账号可用（chat/completions 401）。
 */
export interface ModelProbeResult {
  ok: boolean;
  status: number;
  detail: string;
  elapsedMs: number;
}

export async function probeModelChat(opts: {
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
}): Promise<ModelProbeResult> {
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 45_000);
  const start = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: opts.model,
        messages: [{ role: 'user', content: 'Reply with OK only.' }],
        max_tokens: 32,
        temperature: 0,
      }),
      signal: ctrl.signal,
    });
    const text = await res.text();
    const ok = res.ok && !/"code"\s*:\s*(401|403)|authentication_error|invalid_grant/i.test(text);
    return { ok, status: res.status, detail: ok ? 'ok' : text.slice(0, 400), elapsedMs: Date.now() - start };
  } catch (err) {
    return { ok: false, status: 0, detail: (err as Error).message, elapsedMs: Date.now() - start };
  } finally {
    clearTimeout(timer);
  }
}

export async function assertModelReadyForOnlineEval(opts: {
  baseUrl: string;
  apiKey?: string;
  model: string;
  skip?: boolean;
}): Promise<void> {
  if (opts.skip || !opts.baseUrl || !opts.model) return;
  const probe = await probeModelChat(opts);
  if (!probe.ok) {
    throw new Error(
      `[preflight] 模型端点未就绪（HTTP ${probe.status}，耗时 ${probe.elapsedMs}ms）：${probe.detail}。` +
        '为避免在网关/上游账号故障期间空跑产生虚假 0% 报告或把 infra 失败误计为 failed，本次在线评测拒绝启动。' +
        '请先在 magpie（Providers → WorkBuddy → Sign in again）完成账号恢复并确认 /chat/completions 返回 200 后重跑（或使用 --skip-preflight 强制跑故障测试）。',
    );
  }
  console.log(`[preflight] 模型 ${opts.model} chat/completions 实测 HTTP ${probe.status} 就绪（${probe.elapsedMs}ms）`);
}
