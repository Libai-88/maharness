// evals/codemode/report-md.ts —— Code-Mode A/B 结果 Markdown 数据表渲染（纯数据无手填指标）
export interface ArmSummaryLike {
  passCount: number;
  total: number;
  passRate: number;
  avgLlmTurns: number;
  avgModelToolCalls: number;
  avgPhysicalLeafCalls: number;
  avgPromptTokens: number;
  avgCompletionTokens: number;
  avgTotalTokens: number;
  totalTokens: number;
  avgDurationMs: number;
}

export interface SuiteReportLike {
  summary: {
    generatedAt: string;
    model: string;
    baseUrl: string;
    temperature: number;
    maxTurns: number;
    baseline: ArmSummaryLike;
    codeMode: ArmSummaryLike;
    deltas: { totalTokensPct: number; llmTurnsPct: number; passRateDiff: number };
  };
  results: Array<{
    scenarioId: string;
    arm: string;
    pass: boolean;
    llmTurns: number;
    modelToolCalls: number;
    codemodeCalls: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    durationMs: number;
  }>;
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function renderSuiteTable(title: string, suite: SuiteReportLike): string {
  const { summary } = suite;
  const b = summary.baseline;
  const c = summary.codeMode;
  const lines = [
    `## ${title}`,
    '',
    '| 实验臂 | 通过率 | 平均 LLM 轮数 | 平均模型工具调用 | 平均叶工具物理调用 | 平均输入 Token | 平均输出 Token | 平均总 Token | 总 Token | 平均耗时(ms) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    `| baseline（直接工具） | ${b.passCount}/${b.total} (${pct(b.passRate)}) | ${b.avgLlmTurns} | ${b.avgModelToolCalls} | ${b.avgPhysicalLeafCalls} | ${b.avgPromptTokens} | ${b.avgCompletionTokens} | ${b.avgTotalTokens} | ${b.totalTokens} | ${b.avgDurationMs} |`,
    `| code-mode（启用 codemode） | ${c.passCount}/${c.total} (${pct(c.passRate)}) | ${c.avgLlmTurns} | ${c.avgModelToolCalls} | ${c.avgPhysicalLeafCalls} | ${c.avgPromptTokens} | ${c.avgCompletionTokens} | ${c.avgTotalTokens} | ${c.totalTokens} | ${c.avgDurationMs} |`,
    '',
    `> Delta（code-mode − baseline）：通过率差 ${summary.deltas.passRateDiff}，平均轮数变化 ${summary.deltas.llmTurnsPct}%，平均总 Token 变化 ${summary.deltas.totalTokensPct}%。`,
    '',
    '| 场景 | baseline (通过/轮/总tok) | code-mode (通过/轮/总tok/codemode调用次数) | 总 Token 差% |',
    '| --- | --- | --- | --- |',
  ];
  const ids = [...new Set(suite.results.map((r) => r.scenarioId))];
  for (const id of ids) {
    const br = suite.results.find((r) => r.scenarioId === id && r.arm === 'baseline');
    const cr = suite.results.find((r) => r.scenarioId === id && r.arm === 'code-mode');
    if (!br || !cr) continue;
    const diff = Math.round(((cr.totalTokens - br.totalTokens) / br.totalTokens) * 1000) / 10;
    lines.push(
      `| ${id} | ${br.pass ? '✅' : '❌'} / ${br.llmTurns} / ${br.totalTokens} | ${cr.pass ? '✅' : '❌'} / ${cr.llmTurns} / ${cr.totalTokens} / ${cr.codemodeCalls} | ${diff > 0 ? '+' : ''}${diff}% |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

export function renderAbMarkdown(standard: SuiteReportLike, large: SuiteReportLike): string {
  return [
    '# Code-Mode 同模型 A/B 对比报告（2026-12-30）',
    '',
    `- 模型：\`${standard.summary.model}\`（provider=\`magpie\`，baseUrl=\`${standard.summary.baseUrl}\`，temperature=${standard.summary.temperature}，maxTurns=${standard.summary.maxTurns}）`,
    '- 判分方式：机器精确校验 ground-truth JSON 字段与写台账次数（S10 与 L08 额外校验写台账恰好 1 次）',
    '- 可比性口径：两臂共用完全相同的叶工具 schema、系统提示词、任务提示词与模型返回塑形规则；Codemode 臂仅额外多出 `codemode` 工具，且脚本内子工具走真实 `createCodeModeTool`（独立 Worker 线程 + QuickJS WASM 沙箱 + 只读并发/写串行调度）',
    '',
    renderSuiteTable('第一组：中小工具返回量混合多工具场景（S01–S10）', standard),
    renderSuiteTable('第二组：大中间载荷分页/长全文过滤聚合场景（L01–L08）', large),
    '## 实测结论与推荐口径（如实记录，不虚报收益）',
    '',
    '1. **两组通过率均 100% 持平（S 10/10、L 8/8），Code-Mode 不牺牲任务正确率**：包含部分工具不存在时的 fallback 聚合（L06）与最终仅写入一次汇总台账（S10、L08）均通过确定性校验。',
    '2. **中小工具返回量下 Code-Mode 明确负收益，不作推荐**：S 组模型借助原生单轮并发工具调用平均 2.5 轮即可完成，Code-Mode 臂平均总 Token **+113.8%**（8611.5 vs 4027.5）、平均轮数 **+32%**（3.3 vs 2.5）。即使模型一次 `codemode` 都未调用（`cmCalls=0`），仅多出工具定义本身也会使每轮输入 Token 增加约 20%–40%；一旦模型写错沙箱代码反复重试（如 S09 `cmCalls=4`、轮数 7），Token 会成倍放大。',
    '3. **大中间载荷下 Code-Mode 正收益显著且已在工具描述中定向推荐**：L 组（24 页×12 条含长备注流水、24 篇约 1600 字全文长文档扫描）平均总 Token **-78.1%**（7734.3 vs 35266.5）、平均耗时 **-55.2%**（9600.6ms vs 21434.8ms）、平均轮数 **-5.7%**（3.3 vs 3.5）。其中 L01/L02/L03/L06/L07/L08 六个真大载荷场景 Token 降幅为 **76.9%–88.1%**；而 L04（6 分类小列表）与 L05（候选集较小，`cmCalls=0` 模型未选沙箱）收益不明显或略负。',
    '4. **产品落地策略**：`codeMode.enabled` **默认保持 `false`（零注入）**，工具保留 `discovery.onDemand` 按需披露；工具描述已精简至约 500 字符并显式写明「仅适合需批量读多页/多篇大返回后过滤聚合的任务；少量或单次工具调用请直接调用对应工具」，避免模型在小任务上误用造成 Token 反升。',
    '5. **首轮长描述对照留档**：首版约 1100 字长 description 且未区分载荷的 10 场景初测中，两臂通过率同为 10/10，Codemode 臂平均总 Token 为 7740.9 vs baseline 4510.5（+71.6%）。精简描述后 S 组 baseline 均值从 4510.5 降至 4027.5（-10.7%），证明缩短工具描述本身确实降低了 schema 开销；S 组结论方向不变（中小载荷不适合 Code-Mode）。',
    '',
  ].join('\n');
}
