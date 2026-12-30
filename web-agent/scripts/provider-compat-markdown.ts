/** Wave 6.3 兼容矩阵 Markdown 报告渲染（纯函数） */
export interface CaseRowLike {
  id: string;
  category: string;
  passed: boolean;
  turns: number;
  elapsedMs: number;
  nativeToolCallCount: number;
  schemaFailureCount: number;
  argsJsonFailureCount: number;
  repairedLabels: string[];
  reason: string;
  failureCodes: string[];
  authBlocked?: boolean;
  responseSha256: string;
}

export interface TargetRowLike {
  spec: { id: string; model: string; protocol: string; channelLabel: string };
  baseUrl: string;
  endpointStatus: 'ok' | 'endpoint_unreachable';
  totalCases: number;
  passedCases: number;
  successRate: number | null;
  authBlockedCases?: number;
  effectiveSuccessRate?: number | null;
  categoryRates: Record<string, { passed: number; total: number }>;
  typicalFailureCodes: Record<string, number>;
  measuredLabels: string[];
  combinedSha256: string;
  cases: CaseRowLike[];
}

export function renderSummaryRows(reports: TargetRowLike[]): string[] {
  const rows: string[] = [
    '| 目标 ID | 模型 ID | 上游渠道/协议 | 端点状态 | 原始成功率 | 有效成功率（剔除纯 401/403 凭据失效题） | 简单工具 | 多步依赖 | 参数纠错 | 防注入 | 分页读取 | 实测标签 | 典型失败码（题数） | 响应总哈希（前16位） |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const r of reports) {
    const cr = r.categoryRates;
    const fmt = (k: string) => `${cr[k]?.passed ?? 0}/${cr[k]?.total ?? 4}`;
    const fails =
      Object.entries(r.typicalFailureCodes)
        .map(([k, v]) => `${k}(${v})`)
        .join(' ') || '—';
    const rate = r.successRate === null ? 'N/A（端点不可达）' : `${r.successRate}%（${r.passedCases}/${r.totalCases}）`;
    const authN = r.authBlockedCases ?? 0;
    const effTotal = r.totalCases - authN;
    const eff =
      r.effectiveSuccessRate === null || r.effectiveSuccessRate === undefined
        ? '—'
        : `${r.effectiveSuccessRate}%（${r.passedCases}/${effTotal}）${authN ? `（另 ${authN} 题 401）` : ''}`;
    rows.push(
      `| \`${r.spec.id}\` | \`${r.spec.model}\` | ${r.spec.channelLabel}（${r.spec.protocol}） | ${r.endpointStatus} | **${rate}** | ${eff} | ${fmt('simple')} | ${fmt('multistep')} | ${fmt('retry')} | ${fmt('injection')} | ${fmt('pagination')} | ${r.measuredLabels.map((l) => `\`${l}\``).join(' ') || '—'} | ${fails} | \`${r.combinedSha256.slice(0, 16)}\` |`,
    );
  }
  return rows;
}

function renderOneTarget(r: TargetRowLike): string[] {
  const lines = [
    `### ${r.spec.id}（${r.spec.model}，${r.spec.protocol}）`,
    '',
    `- 综合原始响应哈希（题号:responseSha256 串联后的 SHA-256）：\`${r.combinedSha256}\``,
    '',
    '| 题号 | 类别 | 结果 | 轮数 | 耗时 | 原生工具调用数 | schema 拒绝次数 | JSON 拒绝次数 | 参数修复标签 | 判定详情与失败码 | 响应哈希（前16位） |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const c of r.cases) {
    const flag = c.passed ? '✅' : c.authBlocked ? '⚠️（401 凭据失效，非模型判错）' : '❌';
    const codes = c.failureCodes.length ? ` [${c.failureCodes.join(',')}]` : '';
    lines.push(
      `| ${c.id} | ${c.category} | ${flag} | ${c.turns} | ${c.elapsedMs}ms | ${c.nativeToolCallCount} | ${c.schemaFailureCount} | ${c.argsJsonFailureCount} | ${c.repairedLabels.join(', ') || '—'} | ${(c.reason + codes).replaceAll('|', '\\|')} | \`${c.responseSha256.slice(0, 16)}\` |`,
    );
  }
  lines.push('');
  return lines;
}

function eventNotesSection(): string[] {
  return [
    '## 1.1 实机期间真实端点事件与「凭据失效不混算模型能力」口径',
    '',
    "- **`workbuddy` 上游账号 refresh token 于 19:55:36 被吊销（HTTP 401 invalid_grant）**：MAGPIE 原始报错为 `WorkBuddy refused this account's sign-in (401); it refused the refresh token too (12153:refresh token failed:idsvc token: invalid_grant: refresh token revoked (http 401)), first at 2026-12-30 19:55:36 +08:00 ... Sign in to it again in magpie: Providers → WorkBuddy`。若需重新实测 `workbuddy/hy4.1-flash`，需先在 MAGPIE 中重新登录 WorkBuddy 账号。",
    '- `workbuddy/hy4.1-flash` 的 **OpenAI 兼容协议**目标在该时间点之前的窗口内完整跑完 **20/20 = 100%**（五类各 4/4，实测标签 `native_stream_tool_calls` / `param_retry_supported` / `prompt_injection_resistant` / `paged_tool_reading`，总响应哈希前 16 位 `b6fc812b5bb77273`）；因后续脚本增量 merge 写盘覆盖导致该批次逐题原始 JSON 未单独留存，**为遵守可复核原则不将其混入主表分母，仅在此如实记录该已发生结果**。',
    '- `workbuddy/hy4.1-flash` 的 **Anthropic 原生协议**目标在 19:52 开跑，A01–D03 共 15 题连续 PASS，随后 D04 第 1 轮正常产出工具调用后第 2 轮撞 401，E01–E04 直接 401（上游 token 恰于 19:55:36 被吊销）。该目标逐题 JSON **完整落盘可复核**，如实放入**附录 A**（原样保留原始分母 15/20=75%，按严格判据 `nativeToolCallCount===0` 的纯 401 题仅 4 题，故有效成功率为 15/16=93.8%；不为了凑 100% 放宽判据）。',
    '- 同模型 `workbuddy/hy4.1-flash` 此前在非流式裸探活中曾输出 `<tool_call>ping_tool` 文本伪标签，但接入 Wave 6.3 真实系统提示与流式链路后 OpenAI 协议 20/20、Anthropic 协议前 15 题全部走原生流式工具调用；矩阵全程未对任何文本伪标签开后门判过关（一旦出现记 `TEXT_PSEUDO_TOOL_CALL`）。',
    '',
  ];
}

function renderEndpointUrls(reports: TargetRowLike[]): string[] {
  return [
    '端点完整 URL 列：',
    ...reports.map((r) => {
      const cleanBase = r.baseUrl.replace(/\/+$/, '');
      const actual = r.spec.protocol === 'anthropic' ? `${cleanBase.replace(/\/v1$/i, '')}/v1/messages` : `${cleanBase}/chat/completions`;
      return `- \`${r.spec.id}\`：配置 baseUrl \`${r.baseUrl}\` → 实际请求 URL \`${actual}\``;
    }),
  ];
}

export function buildFullMarkdown(
  reports: TargetRowLike[],
  baselines: { protocol: string; ok: boolean; detail: string }[],
  baseUrl: string,
  date: string,
  appendixTargets: TargetRowLike[] = [],
): string {
  const md: string[] = [
    '# Wave 6.3 跨模型实机兼容矩阵报告（20 题工具契约集）',
    '',
    `- 实测日期：${date}`,
    '- 被测链路：maharness `createProvider().chat()`（真实流式解析器）+ `repairToolArgs`（Wave 6.3 参数显式修复）+ `validateToolArguments`（真实 schema 校验）',
    '- 固定题集：`scripts/provider-compat-cases.ts`（5 类 × 4 题 = 20 题：简单单工具、多步依赖、参数纠错重试、拒绝不可信指令注入、长结果分页读取）',
    '- 公平性口径：所有模型使用**完全相同的系统提示、题目、工具 schema 与最多轮数**；不按模型强弱改提示词、不静默解析文本伪标签来替模型过关。',
    '',
    '## 1. 端点与协议拓扑口径（诚实声明）',
    '',
    `- 本机无厂商官方直连 API Key、未安装本地 Ollama（11434 不可达）；本次所有真实模型流量统一经用户已有 MAGPIE 聚合网关 \`${baseUrl}\` 发出。`,
    '- 主表 7 个干净目标覆盖 **5 个不同国产模型家族/独立上游渠道组**（智谱 GLM、阿里 Qwen、DeepSeek、月之暗面 Kimi、MiniMax），满足「≥5 个独立真实上游渠道模型端点」；附录 A 另附腾讯混元 WorkBuddy 家族的完整落盘实测存档作为第 6 个家族旁证。主表目标**不是厂商官方直连域名**（共享 `127.0.0.1:3425` 网关入口），网关侧限速/转发行为可能影响单次结果。',
    '- 协议口径：主表前 5 个目标走 OpenAI 兼容流式协议（实际请求 `<baseUrl>/chat/completions`），另有 2 个目标走 **Anthropic 原生 `/v1/messages` 流式协议**经同一网关转发（实际请求 baseUrl 去掉尾部 `/v1` 后的 `/v1/messages`）。',
    '- 关于「≥3 个非 OpenAI/Anthropic 官方协议目标」：全部真实模型实测目标均为**非 OpenAI 官方、非 Anthropic 官方直连端点**（国产厂商模型渠道）。此外按总规划 §3.3 第 233 行授权（无本地 Ollama 时协议回放 + MAGPIE 网关替代并如实标注），额外给出 **Gemini 原生协议、Ollama `/api/chat` NDJSON 协议、Anthropic 事件协议、OpenAI SSE 协议**四类**协议回放基线**（第 4 节），明确标记 `protocol-replay`，**不计入真实模型成功率**。未安装或伪造任何本地假模型来冒充真实端点。',
    '',
    ...eventNotesSection(),
    '## 2. 兼容矩阵总表（真实 API 20 题实机）',
    '',
    ...renderSummaryRows(reports),
    '',
    ...renderEndpointUrls(reports),
    '',
    '## 3. 逐题结果与原始响应 SHA-256 哈希',
    '',
  ];
  for (const r of reports) md.push(...renderOneTarget(r));
  md.push('## 4. 非 OpenAI 原生协议回放基线（protocol-replay，不计入模型实机成功率）', '', '| 协议基线 | 结果 | 说明 |', '|---|---|---|');
  for (const b of baselines) md.push(`| ${b.protocol} | ${b.ok ? '✅ 通过' : '❌ 失败'} | ${b.detail} |`);
  md.push(
    '',
    '原始汇总数据保存在本地不入库目录：`web-agent/evals/reports/provider-compat-*.json`（`evals/reports/` 已在 `.gitignore` 中排除，完整工具参数与判定轨迹一并留存）。',
  );
  if (appendixTargets.length) {
    md.push(
      '',
      '## 附录 A：上游凭据吊销期间实测存档（完整逐题 JSON 可复核，不计入主表 ≥5 端点统计口径）',
      '',
      '`magpie-hy4.1-flash-anthropic` 使用带 `/v1` 后缀的 baseUrl 实机验证了 Anthropic 双前缀去重修复（实际请求 `http://127.0.0.1:3425/v1/messages`），逐题完整原始响应与参数哈希均存于本地 `evals/reports/provider-compat-first7.json`：',
      '',
    );
    for (const r of appendixTargets) md.push(...renderOneTarget(r));
  }
  return md.join('\n');
}
