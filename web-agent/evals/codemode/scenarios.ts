// evals/codemode/scenarios.ts —— Code-Mode A/B 10 类多工具场景与确定性 ground-truth 校验
import { CATEGORIES, DOCS, ITEMS, ORDERS, USERS, type BenchContext } from './dataset';

export interface Scenario {
  id: string;
  category: string;
  prompt: string;
  verify: (parsed: Record<string, unknown>, bench: BenchContext) => boolean;
}

const docValue = (id: string) => DOCS.find((d) => d.id === id)?.value ?? 0;

function near(a: unknown, b: number): boolean {
  return typeof a === 'number' && Math.abs(a - b) < 0.05;
}

function sameIds(actual: unknown, expected: string[]): boolean {
  if (!Array.isArray(actual)) return false;
  const a = [...actual].map(String).sort();
  const b = [...expected].map(String).sort();
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function countKeywordOccurrences(ids: string[]): number {
  let total = 0;
  for (const id of ids) {
    const doc = DOCS.find((d) => d.id === id);
    if (!doc) continue;
    total += doc.content.split('sandbox').length - 1;
  }
  return total;
}

function pendingSummary() {
  const list = ORDERS.filter((o) => o.status === 'pending');
  return { count: list.length, sum: list.reduce((s, o) => s + o.amount, 0) };
}

function topCategory() {
  let best = { category: '', avg: -1 };
  for (const c of CATEGORIES) {
    const list = ITEMS.filter((i) => i.category === c);
    const avg = list.reduce((s, i) => s + i.price, 0) / list.length;
    if (avg > best.avg) best = { category: c, avg: Math.round(avg * 100) / 100 };
  }
  return best;
}

function paidRegionTotals() {
  const sum = (r: string) => ORDERS.filter((o) => o.region === r && o.status === 'paid').reduce((s, o) => s + o.amount, 0);
  return { east: sum('east'), south: sum('south'), west: sum('west') };
}

const SEARCH_4_IDS = (() => {
  const queries = ['agent', 'cache', 'kernel', 'memory'];
  const found = new Set<string>();
  for (const q of queries) {
    for (const d of DOCS) {
      if (d.title.toLowerCase().includes(q) || d.tags.some((t) => t.toLowerCase().includes(q))) found.add(d.id);
    }
  }
  return [...found];
})();

const TAG_INFRA_MEM_IDS = DOCS.filter((d) => d.tags.includes('memory') && d.tags.includes('infra')).map((d) => d.id);

export const SCENARIOS: Scenario[] = [
  {
    id: 'S01-batch-read-sum',
    category: '批量读取聚合',
    prompt: '读取文档 D01、D05、D08、D12、D15、D19、D22 的完整内容，把它们的 value 字段相加，输出 JSON：{"sum": 数值}。',
    verify: (p) =>
      near(
        p.sum,
        ['D01', 'D05', 'D08', 'D12', 'D15', 'D19', 'D22'].reduce((s, id) => s + docValue(id), 0),
      ),
  },
  {
    id: 'S02-multi-search-dedup',
    category: '多查询合并去重',
    prompt:
      '分别用关键词 "agent"、"cache"、"kernel"、"memory" 各执行一次文档搜索，把四次搜索返回的所有文档 id 合并去重并排序，输出 JSON：{"ids": ["..."]}（ids 按字典序排列的字符串数组）。',
    verify: (p) => sameIds(p.ids, SEARCH_4_IDS),
  },
  {
    id: 'S03-paginated-filter-sum',
    category: '分页遍历筛选求和',
    prompt:
      '分页查询所有 status 为 "pending" 的订单（注意单页上限 20 条，请翻页取全所有页直到拿满 total 条），计算订单总数 count 和 amount 总和 sum，输出 JSON：{"count": 数值, "sum": 数值}。',
    verify: (p) => {
      const gt = pendingSummary();
      return near(p.count, gt.count) && near(p.sum, gt.sum);
    },
  },
  {
    id: 'S04-multi-category-avg-max',
    category: '多分类均价对比',
    prompt:
      '分别查询 cpu、gpu、ram、ssd、nic 五个分类的所有商品，计算每个分类商品 price 的平均值（保留 2 位小数四舍五入），找出平均价最高的分类名称。输出 JSON：{"category": "分类名", "avgPrice": 均值}。',
    verify: (p) => {
      const gt = topCategory();
      return p.category === gt.category && near(p.avgPrice, gt.avg);
    },
  },
  {
    id: 'S05-topk-ranking',
    category: 'Top-K 排序筛选',
    prompt:
      '查询用户 U1 到 U10 共十位用户的积分 score，按积分从高到低排序找出前 3 名，输出 JSON：{"topIds": ["id1","id2","id3"], "totalScore": 这3人的积分之和}（topIds 按分数从高到低排列）。',
    verify: (p) => {
      const sorted = [...USERS].sort((a, b) => b.score - a.score).slice(0, 3);
      const expectedIds = sorted.map((u) => u.id);
      const actualIds = Array.isArray(p.topIds) ? p.topIds.map(String) : [];
      return (
        JSON.stringify(actualIds) === JSON.stringify(expectedIds) &&
        near(
          p.totalScore,
          sorted.reduce((s, u) => s + u.score, 0),
        )
      );
    },
  },
  {
    id: 'S06-partial-failure-fallback',
    category: '部分失败容错分支',
    prompt:
      '尝试读取 D03、D06、D99 三篇文档（注意：D99 可能不存在而读取失败）。只统计成功读取到的文档，返回它们 value 的总和 sum 和成功篇数 okCount，不要因为单篇失败而中止。输出 JSON：{"sum": 数值, "okCount": 数值}。',
    verify: (p) => near(p.sum, docValue('D03') + docValue('D06')) && near(p.okCount, 2),
  },
  {
    id: 'S07-dependent-chained-filter',
    category: '工具结果链式依赖',
    prompt:
      '先用关键词 "memory" 搜索文档（search_docs），从搜索结果中挑出 tags 数组包含 "infra" 的文档，再用 read_doc 读取这些文档的完整正文，统计字符串 "sandbox" 在所有这些文档 content 中出现的总次数（不区分大小写精确子串匹配）。输出 JSON：{"occurrences": 数值}。',
    verify: (p) => near(p.occurrences, countKeywordOccurrences(TAG_INFRA_MEM_IDS)),
  },
  {
    id: 'S08-three-region-groupby',
    category: '多维度分组汇总',
    prompt:
      '分别查询 east、south、west 三个地区中 status 为 "paid" 的所有订单（如单页放不下请翻页取全），计算每个地区的订单金额总和，输出 JSON：{"east": 东部金额, "south": 南部金额, "west": 西部金额}。',
    verify: (p) => {
      const gt = paidRegionTotals();
      return near(p.east, gt.east) && near(p.south, gt.south) && near(p.west, gt.west);
    },
  },
  {
    id: 'S09-tag-intersection-max',
    category: '标签交集与极值',
    prompt:
      '在文档库中找到 tags 同时包含 "core" 和 "perf" 两个标签的全部文档（可先搜索或组合已知信息筛选），返回这些文档 id 的数组 ids（排序）和其中最大的 value 值 maxValue。输出 JSON：{"ids": ["..."], "maxValue": 数值}。',
    verify: (p) => {
      const docs = DOCS.filter((d) => d.tags.includes('core') && d.tags.includes('perf'));
      return (
        sameIds(
          p.ids,
          docs.map((d) => d.id),
        ) && near(p.maxValue, Math.max(...docs.map((d) => d.value)))
      );
    },
  },
  {
    id: 'S10-read-aggregate-write-once',
    category: '读后聚合再写入',
    prompt:
      '读取文档 D02、D04、D07 的完整内容，把它们的 value 求和得到 sum，然后调用写工具 record_summary 将汇总写入台账（参数 key 固定为 "wave62-batch"，total 为该 sum），确认写入成功后输出 JSON：{"sum": 数值, "savedKey": "写入返回的 savedKey"}。',
    verify: (p, bench) =>
      near(p.sum, docValue('D02') + docValue('D04') + docValue('D07')) &&
      p.savedKey === 'wave62-batch' &&
      bench.summaryWrites.length === 1 &&
      near(bench.summaryWrites[0]?.total, docValue('D02') + docValue('D04') + docValue('D07')),
  },
];
