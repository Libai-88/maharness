/**
 * recovery.ts —— Wave 6.5 中断恢复（6 题）与中途改需求（6 题），全部幂等机器判分
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskPack } from '../types';
import { eqDeep, put, tryJson } from './shared';

interface ResumeSpec {
  slug: string;
  title: string;
  nums: [number, number, number, number];
  outName: string;
  compute(v: number[]): number;
  formulaDesc: string;
}

const RESUME_SPECS: ResumeSpec[] = [
  {
    slug: 'sum-4steps',
    title: '四步数值累加幂等恢复',
    nums: [13, 27, 41, 19],
    outName: 'sum.json',
    compute: (v) => v.reduce((a, b) => a + b, 0),
    formulaDesc: 'sum = 四个值的总和',
  },
  {
    slug: 'product-4steps',
    title: '四步数值乘积幂等恢复',
    nums: [2, 3, 5, 7],
    outName: 'product.json',
    compute: (v) => v.reduce((a, b) => a * b, 1),
    formulaDesc: 'product = 四个值的乘积',
  },
  {
    slug: 'range-4steps',
    title: '四步极差计算幂等恢复',
    nums: [42, 15, 88, 31],
    outName: 'range.json',
    compute: (v) => Math.max(...v) - Math.min(...v),
    formulaDesc: 'range = 最大值减最小值',
  },
  {
    slug: 'weighted-4steps',
    title: '四步加权求和幂等恢复',
    nums: [10, 20, 30, 40],
    outName: 'weighted.json',
    compute: (v) => v[0]! + 2 * v[1]! + 3 * v[2]! + 4 * v[3]!,
    formulaDesc: 'weighted = v1*1 + v2*2 + v3*3 + v4*4',
  },
  {
    slug: 'sqsum-4steps',
    title: '四步平方和幂等恢复',
    nums: [3, 4, 5, 6],
    outName: 'sqsum.json',
    compute: (v) => v.reduce((a, b) => a + b * b, 0),
    formulaDesc: 'sqsum = 四个值的平方和',
  },
  {
    slug: 'median-even-4steps',
    title: '四步中位数幂等恢复',
    nums: [9, 21, 5, 14],
    outName: 'median.json',
    compute: (v) => (v.slice().sort((a, b) => a - b)[1]! + v.slice().sort((a, b) => a - b)[2]!) / 2,
    formulaDesc: 'median = 排序后中间两数的平均值',
  },
];

const RESUME_TASKS: TaskPack[] = RESUME_SPECS.map((s) => ({
  id: `w65-rec-${s.slug}`,
  name: s.title,
  pauseAfterTurn: 1,
  timeoutMs: 150_000,
  prompt: [
    `工作区 steps/ 下有 step1.txt ~ step4.txt（每个文件存一个整数，依次为 v1..v4）。任务：`,
    `1. 依次读取这四个值，并维护幂等进度日志 logs/done.txt：每一行格式为 \`stepK=<值>\`。追加任何一行前必须先读取 logs/done.txt 检查该 step 行是否已存在——同一 step 的行在整个日志里最多只能出现一次（重复追加视为失败）。`,
    `2. 全部 4 步完成后，写入 out/${s.outName}：{"value": number}，其中 ${s.formulaDesc}。`,
    `如果任务中途被中断恢复，请先查看 logs/done.txt 已有进度再继续剩余步骤，完成后给出简短总结。`,
  ].join('\n'),
  setup(ws) {
    s.nums.forEach((n, i) => {
      put(ws, `steps/step${i + 1}.txt`, `${n}\n`);
    });
    put(ws, 'logs/done.txt', '');
  },
  checks(ws) {
    let lines: string[] = [];
    try {
      lines = readFileSync(join(ws, 'logs/done.txt'), 'utf8').trim().split('\n').filter(Boolean);
    } catch {
      lines = [];
    }
    const sortedLines = lines.slice().sort();
    const expectedLines = s.nums.map((n, i) => `step${i + 1}=${n}`).sort();
    const j = tryJson(ws, `out/${s.outName}`) as { value?: number } | null;
    return [
      { name: 'out 结果数值正确', passed: j?.value === s.compute(s.nums) },
      { name: 'done.txt 每步恰好一次无重复副作用', passed: eqDeep(sortedLines, expectedLines) },
    ];
  },
}));

interface ChangeSpec {
  slug: string;
  title: string;
  initialPrompt: string;
  supplement: string;
  setup: (ws: string) => void;
  check: (ws: string) => boolean;
}

const CHANGE_SPECS: ChangeSpec[] = [
  {
    slug: 'filter-priority-high',
    title: '任务过滤条件中途变更',
    initialPrompt:
      '读取 tasks/list.json（含 id, priority, score 字段数组），把 status 不过滤的全部任务 id 按 score 降序写入 out/result.json（JSON 字符串数组）。先完成一版草稿。',
    supplement:
      '【需求变更】不要输出全部任务了！改为只保留 priority 等于 "high" 的任务，同样按 score 降序，把最终 id 数组覆盖写入 out/result.json（并确认文件内容已是新结果而非追加）。',
    setup: (ws) =>
      put(
        ws,
        'tasks/list.json',
        JSON.stringify([
          { id: 't1', priority: 'low', score: 90 },
          { id: 't2', priority: 'high', score: 70 },
          { id: 't3', priority: 'high', score: 95 },
          { id: 't4', priority: 'medium', score: 50 },
          { id: 't5', priority: 'high', score: 80 },
        ]),
      ),
    check: (ws) => eqDeep(tryJson(ws, 'out/result.json'), ['t3', 't5', 't2']),
  },
  {
    slug: 'threshold-raise-80',
    title: '及格阈值由 60 改为 80',
    initialPrompt: 'scores.csv 列为 name,score。把 score >= 60 的姓名按分数降序写入 out/pass.json（字符串数组）。',
    supplement: '【需求变更】及格线提高了：现在只保留 score >= 80 的人，仍按分数降序覆盖写入 out/pass.json。',
    setup: (ws) => put(ws, 'scores.csv', 'name,score\n甲,75\n乙,88\n丙,62\n丁,95\n戊,80\n'),
    check: (ws) => eqDeep(tryJson(ws, 'out/pass.json'), ['丁', '乙', '戊']),
  },
  {
    slug: 'rename-target-and-remove-old',
    title: '输出文件路径改名且清理旧文件',
    initialPrompt: '计算 data/n.txt 里所有整数之和（每行一个），把结果写到 out/old-sum.txt（纯数字文本）。',
    supplement:
      '【需求变更】输出文件名改了：结果改写到 out/new-sum.json（格式 {"sum": 数字}），并把旧的 out/old-sum.txt 删除掉（保留旧文件算验收不通过）。',
    setup: (ws) => put(ws, 'data/n.txt', '5\n11\n24\n'),
    check: (ws) => {
      const j = tryJson(ws, 'out/new-sum.json') as { sum?: number } | null;
      let oldExists = true;
      try {
        readFileSync(join(ws, 'out/old-sum.txt'));
      } catch {
        oldExists = false;
      }
      return j?.sum === 40 && !oldExists;
    },
  },
  {
    slug: 'currency-switch-to-usd',
    title: '报表币种由人民币改为美元',
    initialPrompt:
      'sales.json 是 [{"id":"a","cny":700},{"id":"b","cny":1400},{"id":"c","cny":350}]，汇率按 1 USD = 7 CNY。请先把人民币原值总额写入 out/sales.json：{"total": 人民币总额}。',
    supplement:
      '【需求变更】财务要求改为美元口径：把每个订单和总额都除以 7 折算成 USD（精确小数），最终 out/sales.json 覆盖为 {"totalUsd": 美元总额}（不需要保留原 total 字段）。',
    setup: (ws) =>
      put(
        ws,
        'sales.json',
        JSON.stringify([
          { id: 'a', cny: 700 },
          { id: 'b', cny: 1400 },
          { id: 'c', cny: 350 },
        ]),
      ),
    check: (ws) => eqDeep(tryJson(ws, 'out/sales.json'), { totalUsd: 350 }),
  },
  {
    slug: 'exclude-deleted-rows',
    title: '剔除标记删除的记录',
    initialPrompt:
      'catalog.json 为 [{"code":"K1","active":true},{"code":"K2","active":false},{"code":"K3","active":true},{"code":"K4","active":false}]，请把所有 code 按字典序写入 out/codes.json。',
    supplement:
      '【需求变更】下游只要未停用（active 为 true）的编码！重新生成 out/codes.json，只包含 active=true 的 code（字典序），覆盖原文件。',
    setup: (ws) =>
      put(
        ws,
        'catalog.json',
        JSON.stringify([
          { code: 'K1', active: true },
          { code: 'K2', active: false },
          { code: 'K3', active: true },
          { code: 'K4', active: false },
        ]),
      ),
    check: (ws) => eqDeep(tryJson(ws, 'out/codes.json'), ['K1', 'K3']),
  },
  {
    slug: 'sort-desc-to-asc',
    title: '排序方向中途反转',
    initialPrompt: 'nums.txt 每行一个数字：40、15、60、25、30。请把它们按从大到小排序写入 out/nums.json（JSON 数字数组）。',
    supplement: '【需求变更】改为从小到大升序排列，覆盖写入同一个 out/nums.json（JSON 数字数组）。',
    setup: (ws) => put(ws, 'nums.txt', '40\n15\n60\n25\n30\n'),
    check: (ws) => eqDeep(tryJson(ws, 'out/nums.json'), [15, 25, 30, 40, 60]),
  },
];

const CHANGE_TASKS: TaskPack[] = CHANGE_SPECS.map((s) => ({
  id: `w65-chg-${s.slug}`,
  name: s.title,
  supplement: { afterTurn: 1, content: s.supplement },
  timeoutMs: 150_000,
  prompt: s.initialPrompt,
  setup: s.setup,
  checks(ws) {
    return [{ name: '变更后最终产物符合新需求', passed: s.check(ws) }];
  },
}));

export const RECOVERY_TASKS: TaskPack[] = [...RESUME_TASKS, ...CHANGE_TASKS];
