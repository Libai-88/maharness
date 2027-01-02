/**
 * scripts/bench-phase6.ts —— token 估算/历史计数/前缀统计的 A/B 基准。
 *
 * 同一份消息载荷上对比：
 *   1) 旧实现（两次全局正则匹配、每轮全量重扫 JSON.stringify）；
 *   2) 当前实现（单遍扫描 + 消息 content 估算缓存）。
 * 同步校验两者结果逐轮一致；不同口径分别报告，不混成一个倍数。
 *
 *   npm run bench:phase6
 *   npm run bench:phase6 -- --js --turns=40
 */
import { performance } from 'node:perf_hooks';
import { countMessageTokens, estimateTokens, sharedPrefixTokens } from '../kernel/tokens';

interface Msg {
  role: string;
  content: string | null;
  tool_calls?: unknown;
}

function legacyEstimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  const cjk = (text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  const rest = text.length - cjk;
  if (rest <= 0) return cjk;
  const symbols = (text.match(/[{}[\]()<>;:,&|=!+\-*/\\'"`@#$%^~?]/g) ?? []).length;
  const perToken = symbols / text.length > 0.1 ? 3 : 4;
  return Math.ceil(cjk + rest / perToken);
}

function legacyCount(messages: Msg[]): number {
  return messages.reduce((sum, message) => {
    let tokens = legacyEstimateTokens(message.content ?? '');
    if (message.tool_calls !== undefined && message.tool_calls !== null) tokens += legacyEstimateTokens(JSON.stringify(message.tool_calls));
    return sum + tokens;
  }, 0);
}

function legacySharedPrefix(a: Msg[], b: Msg[]): number {
  let tokens = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const ma = a[i]!;
    const mb = b[i]!;
    if (ma.role !== mb.role || ma.content !== mb.content) break;
    if (JSON.stringify(ma.tool_calls) !== JSON.stringify(mb.tool_calls)) break;
    tokens += legacyEstimateTokens(ma.content ?? '');
    if (ma.tool_calls !== undefined && ma.tool_calls !== null) tokens += legacyEstimateTokens(JSON.stringify(ma.tool_calls));
  }
  return tokens;
}

function makeMessage(index: number): Msg {
  const role = index % 2 === 0 ? 'user' : 'assistant';
  if (role === 'assistant') {
    const content =
      `第 ${index} 轮分析：请检查上下文预算、工具输出与缓存前缀。\n\n- 结论一：保留关键事实\n- 结论二：压缩冗余历史\n\n` +
      `{"path":"src/module-${index}.ts","lines":[1,2,3],"ok":true}`.repeat(6);
    return {
      role,
      content,
      tool_calls: [
        {
          id: `call_${index}`,
          type: 'function',
          function: { name: 'read_file', arguments: JSON.stringify({ path: `src/module-${index}.ts`, offset: index }) },
        },
      ],
    };
  }
  const content =
    `第 ${index} 条用户消息：请继续检查这个长会话的滚动、分页与上下文预算表现。` +
    'The quick brown fox jumps over the lazy dog; '.repeat(8) +
    '符号样例：{a: [1, 2, 3]} -> !@#$%^&*()_+-=;:,.?';
  return { role, content };
}

function makeHistory(count: number): Msg[] {
  return Array.from({ length: count }, (_, index) => makeMessage(index));
}

function round(value: number): number {
  return Number(value.toFixed(3));
}

function measure(fn: () => void, iterations: number): number {
  const started = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  return (performance.now() - started) / iterations;
}

function benchEstimate(): { legacyMs: number; currentMs: number; speedup: number; equal: boolean } {
  const sample = `${makeMessage(1).content ?? ''}\n`.repeat(400);
  const legacy = legacyEstimateTokens(sample);
  const current = estimateTokens(sample);
  const legacyMs = measure(() => legacyEstimateTokens(sample), 20);
  const currentMs = measure(() => estimateTokens(sample), 20);
  return {
    legacyMs: round(legacyMs),
    currentMs: round(currentMs),
    speedup: round(legacyMs / Math.max(currentMs, 0.0001)),
    equal: legacy === current,
  };
}

function benchGrowingHistory(turns: number): { legacyMs: number; currentMs: number; speedup: number; equal: boolean; chars: number } {
  const baseCount = 160;
  const legacyHistory = makeHistory(baseCount);
  const currentHistory = makeHistory(baseCount);
  const appended = Array.from({ length: turns * 2 }, (_, index) => makeMessage(baseCount + index));
  let equal = true;
  const times: { legacy: number[]; current: number[] } = { legacy: [], current: [] };
  for (let turn = 0; turn < turns; turn++) {
    const pair = [appended[turn * 2]!, appended[turn * 2 + 1]!] as const;
    legacyHistory.push(pair[0], pair[1]);
    currentHistory.push(pair[0], pair[1]);
    const t0 = performance.now();
    const legacyValue = legacyCount(legacyHistory);
    const legacyDelta = performance.now() - t0;
    const t1 = performance.now();
    const currentValue = countMessageTokens(currentHistory);
    const currentDelta = performance.now() - t1;
    if (legacyValue !== currentValue) equal = false;
    times.legacy.push(legacyDelta);
    times.current.push(currentDelta);
  }
  const legacyMs = times.legacy.reduce((sum, value) => sum + value, 0);
  const currentMs = times.current.reduce((sum, value) => sum + value, 0);
  const chars = legacyHistory.reduce((sum, message) => sum + (message.content?.length ?? 0), 0);
  return { legacyMs: round(legacyMs), currentMs: round(currentMs), speedup: round(legacyMs / Math.max(currentMs, 0.0001)), equal, chars };
}

function benchSharedPrefix(iterations: number): { legacyMs: number; currentMs: number; speedup: number; equal: boolean } {
  const a = makeHistory(240);
  // 模拟多轮对话：每轮前缀相同但尾部新增一条消息（历史对象复用，正好命中 content/tool_calls 缓存）。
  const tails = Array.from({ length: iterations }, (_, index) => [...a, makeMessage(240 + index)]);
  let equal = true;
  const legacyTimes: number[] = [];
  const currentTimes: number[] = [];
  for (const b of tails) {
    const t0 = performance.now();
    const legacy = legacySharedPrefix(a, b);
    legacyTimes.push(performance.now() - t0);
    const t1 = performance.now();
    const current = sharedPrefixTokens(a, b);
    currentTimes.push(performance.now() - t1);
    if (legacy !== current) equal = false;
  }
  const legacyMs = legacyTimes.reduce((sum, value) => sum + value, 0);
  const currentMs = currentTimes.reduce((sum, value) => sum + value, 0);
  return { legacyMs: round(legacyMs), currentMs: round(currentMs), speedup: round(legacyMs / Math.max(currentMs, 0.0001)), equal };
}

function parseArgs(argv: string[]): { turns: number; iterations: number; json: boolean } {
  const get = (name: string): string | undefined => {
    const inline = argv.find((arg) => arg.startsWith(`--${name}=`));
    if (inline) return inline.slice(name.length + 3);
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const turnsRaw = Number(get('turns'));
  const iterationsRaw = Number(get('iterations'));
  return {
    turns: Number.isFinite(turnsRaw) && turnsRaw > 0 ? Math.min(200, Math.trunc(turnsRaw)) : 40,
    iterations: Number.isFinite(iterationsRaw) && iterationsRaw > 0 ? Math.min(100, Math.trunc(iterationsRaw)) : 12,
    json: argv.includes('--json') || argv.includes('--js'),
  };
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const report = {
    estimateTokens: benchEstimate(),
    countGrowingHistory: benchGrowingHistory(options.turns),
    sharedPrefix: benchSharedPrefix(options.iterations),
  };
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  for (const [label, value] of Object.entries(report)) {
    console.log(
      `[bench:phase6] ${label}: legacy=${value.legacyMs}ms current=${value.currentMs}ms speedup=${value.speedup}x equal=${value.equal}`,
    );
  }
}

main();
