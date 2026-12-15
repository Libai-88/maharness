import type { AgentRunSummary } from '../../kernel/plugin-api';
import { bigramSet, contentWords, dice } from './sdk';
import type { EvolveStateStore } from './state';
import type { RunSignal } from './types';

const EMPHASIS_PATTERNS: { re: RegExp; why: string }[] = [
  { re: /(记住|记一下|以后(都|每次|再也?不|一定|务必)|下次(也|记得|一定))/, why: '用户给出了需要长期遵守的指示' },
  { re: /(不要(再|要|得)|别再|禁止|不准|不许|务必不要|千万别)/, why: '用户划定了禁止事项' },
  { re: /(必须|一定要|务必|规范|约定|标准做法|按.*(流程|规范|约定))/, why: '用户强调了做法的强制性' },
  { re: /(每次.*(都要|都必须|记得)|总是(要|记得))/, why: '用户描述了应每次都执行的步骤' },
];

const STOPWORDS_SKILL = /^(好的|谢谢|继续|然后呢|嗯)+[。！!？?]*$/;

/** 更新工具失败统计并判断本次 run 应该沉淀哪类技能；不满足条件返回 null。 */
export function classifyRun(summary: AgentRunSummary, store: EvolveStateStore, minFailures: number): RunSignal | null {
  const state = store.state;
  for (const [tool, n] of Object.entries(summary.failedTools)) {
    const row = state.toolStats[tool] ?? { calls: 0, fails: 0, lastFailTs: 0 };
    state.toolStats[tool] = row;
    row.fails += n;
    row.lastFailTs = Date.now();
    store.markDirty();
  }
  const q = String(summary.question ?? '').trim();
  if (!q || STOPWORDS_SKILL.test(q)) return null;

  const emphasis = EMPHASIS_PATTERNS.find((pattern) => pattern.re.test(q));
  const signals: string[] = [];
  let name = '';
  let description = '';
  let reason = '';
  if (emphasis) {
    signals.push('用户强调');
    name = `rule-${store.slug(q.slice(0, 24))}`;
    description = `固化用户强调的做法：${q.slice(0, 120)}`;
    reason = emphasis.why;
  } else if (summary.toolFailures >= minFailures) {
    const worst = Object.entries(summary.failedTools).sort((a, b) => b[1] - a[1])[0];
    signals.push('高失败环节');
    name = `fix-${store.slug(worst?.[0] ?? 'tool')}-failures`;
    description = `把「${worst?.[0] ?? '工具'}」反复失败后摸索出的正确路径固化为技能`;
    reason = `本次任务工具失败 ${summary.toolFailures} 次`;
  } else {
    if (!seenRepeatedQuestion(state, q, store)) return null;
    signals.push('重复任务');
    name = `flow-${store.slug(q.slice(0, 24))}`;
    description = `重复出现的任务流程，沉淀后可直接套用：${q.slice(0, 100)}`;
    reason = '近 30 天内出现相似问题';
  }
  addHistoricalFailureSignal(signals, summary, state, minFailures);
  return { signals, name, description, reason };
}

function seenRepeatedQuestion(state: EvolveStateStore['state'], q: string, store: EvolveStateStore): boolean {
  const hist = state.questions.find(
    (item) => Date.now() - item.ts < 30 * 864e5 && dice(bigramSet(contentWords(item.text)), bigramSet(contentWords(q))) >= 0.55,
  );
  if (hist) return true;
  state.questions.push({ text: q.slice(0, 200), ts: Date.now() });
  if (state.questions.length > 200) state.questions.shift();
  store.markDirty();
  return false;
}

function addHistoricalFailureSignal(
  signals: string[],
  summary: AgentRunSummary,
  state: EvolveStateStore['state'],
  minFailures: number,
): void {
  for (const tool of Object.keys(summary.failedTools)) {
    if ((state.toolStats[tool]?.fails ?? 0) >= minFailures * 2 && !signals.includes('历史高失败')) signals.push('历史高失败');
  }
}
