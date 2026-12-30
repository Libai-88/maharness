// evals/codemode/scenarios-large.ts —— 大中间载荷 Code-Mode A/B 场景与确定性 ground-truth
import { LDOCS, LPRODUCTS, LORDERS, LUSERS } from './dataset-large';
import type { BenchContext } from './dataset';
import type { Scenario } from './scenarios';

function near(a: unknown, b: number, tol = 0.05): boolean {
  return typeof a === 'number' && Math.abs(a - b) < tol;
}

function countWord(text: string, word: string): number {
  return text.split(word).length - 1;
}

const refunded = LORDERS.filter((o) => o.status === 'refunded');
const northPaid = LORDERS.filter((o) => o.region === '华北' && o.status === 'paid');
const shipped = LORDERS.filter((o) => o.status === 'shipped');
const ip68 = LPRODUCTS.filter((p) => p.spec.includes('IP68'));
const nebulaDocs = LDOCS.filter((d) => d.content.includes('nebula-token'));
const magpieIds = LDOCS.filter((d) => d.content.includes('magpie') || d.title.includes('magpie') || d.tags.includes('magpie')).map(
  (d) => d.id,
);
const tpDocs = LDOCS.filter((d) => magpieIds.includes(d.id) && countWord(d.content, 'throughput') >= 2);
const storageDocs = LDOCS.filter((d) => d.tags.includes('storage'));
const storageSum = storageDocs.reduce((s, d) => s + d.value, 0);

export const LARGE_SCENARIOS: Scenario[] = [
  {
    id: 'L01-all-pages-refund-sum',
    category: '24页流水全量翻页聚合',
    prompt:
      '使用 query_large_orders（每次返回 12 条，必须翻页遍历到 totalPages 取全所有页）统计全部状态为 "refunded" 的订单，返回严格 JSON {"count": 笔数, "sum": 总金额（保留2位小数）}，只输出 JSON。',
    verify: (r) =>
      r.count === refunded.length &&
      near(
        r.sum,
        refunded.reduce((s, o) => s + o.amount, 0),
      ),
  },
  {
    id: 'L02-24-full-docs-token-scan',
    category: '24篇长全文批量扫描过滤',
    prompt:
      '批量读取 id 从 LD01 到 LD24 的全部长文档（用 read_large_doc），找出正文中包含字符串 "nebula-token" 的文档，返回严格 JSON {"ids": 文档id数组, "avgValue": 这些文档value的平均值（保留2位小数）}，只输出 JSON。',
    verify: (r) => {
      const ids = Array.isArray(r.ids) ? (r.ids as string[]).map(String).sort() : [];
      const exp = nebulaDocs.map((d) => d.id).sort();
      const avg = nebulaDocs.reduce((s, d) => s + d.value, 0) / nebulaDocs.length;
      return ids.length === exp.length && ids.every((v, i) => v === exp[i]) && near(r.avgValue, Math.round(avg * 100) / 100, 0.06);
    },
  },
  {
    id: 'L03-region-status-cross-pages',
    category: '多条件交叉分页过滤求和',
    prompt:
      '用 query_large_orders 遍历全部订单页（page 从 1 到 totalPages，每页 12 条），筛选 region 等于 "华北" 且 status 等于 "paid" 的订单，返回严格 JSON {"count": 笔数, "sum": 总金额（保留2位小数）}，只输出 JSON。',
    verify: (r) =>
      r.count === northPaid.length &&
      near(
        r.sum,
        northPaid.reduce((s, o) => s + o.amount, 0),
      ),
  },
  {
    id: 'L04-spec-sheet-keyword-max',
    category: '多分类长规格表特征聚合',
    prompt:
      '用 list_large_products 分别查询 6 个分类（gateway、sensor、server、storage、power、display）获取全部商品，找出 spec 字段中包含 "IP68" 的商品，返回严格 JSON {"count": 商品数量, "maxPrice": 其中最高price（保留2位小数）}，只输出 JSON。',
    verify: (r) => r.count === ip68.length && near(r.maxPrice, Math.max(...ip68.map((p) => p.price))),
  },
  {
    id: 'L05-search-then-fulltext-threshold',
    category: '索引检索到全文阈值二次筛选',
    prompt:
      '先用 search_large_docs({ query: "magpie" }) 找到候选文档 id，再用 read_large_doc 读取这些候选文档正文，筛选正文中字符串 "throughput" 出现次数不少于 2 次的文档，返回严格 JSON {"count": 文档数, "maxValue": 这些文档最大value}，只输出 JSON。',
    verify: (r) => r.count === tpDocs.length && near(r.maxValue, Math.max(...tpDocs.map((d) => d.value))),
  },
  {
    id: 'L06-partial-missing-doc-ids-fallback',
    category: '批量部分失败容错聚合',
    prompt: `批量读取以下文档 id（部分 id 不存在，需对读取失败项跳过不中断）：${[...LDOCS.map((d) => d.id), 'LD91', 'LD92', 'LD93', 'LD94', 'LD95', 'LD96'].join(', ')}。在成功读取的文档中筛选 tags 数组包含 "storage" 的文档，返回严格 JSON {"count": 所有成功读取的文档篇数, "storageCount": 含storage标签的篇数, "storageSum": 含storage标签文档的value之和}，只输出 JSON。`,
    verify: (r) => r.count === LDOCS.length && r.storageCount === storageDocs.length && near(r.storageSum, storageSum),
  },
  {
    id: 'L07-pending-buyers-tier-lookup',
    category: '大列表去重关联画像聚合',
    prompt:
      '用 query_large_orders 拉取全部页订单，找出所有 status 为 "pending" 的订单，收集它们去重后的 buyer id 列表并用 lookup_large_user 查询这些买家详情，返回严格 JSON {"buyerCount": 去重买家总数, "goldBuyers": 其中tier等于gold的买家数, "pendingSum": 所有pending订单总金额（保留2位小数）}，只输出 JSON。',
    verify: (r) => {
      const pending = LORDERS.filter((o) => o.status === 'pending');
      const buyers = new Set(pending.map((o) => o.buyer));
      const goldIds = [...buyers].filter((b) => LUSERS_TIER(b) === 'gold');
      return (
        r.buyerCount === buyers.size &&
        r.goldBuyers === goldIds.length &&
        near(
          r.pendingSum,
          pending.reduce((s, o) => s + o.amount, 0),
        )
      );
    },
  },
  {
    id: 'L08-aggregate-and-write-once',
    category: '大载荷聚合后单次写台账',
    prompt:
      '用 query_large_orders 拉取全部订单，计算 status 为 "shipped" 的订单笔数 count 与总金额 total（保留2位小数），然后调用 record_large_summary 写入一次汇总记录（key 为 "shipped_summary"，参数传 { key, count, total }），最后返回严格 JSON {"count": 笔数, "total": 总金额}，只输出 JSON。',
    verify: (r, bench: BenchContext) => {
      const total = shipped.reduce((s, o) => s + o.amount, 0);
      return (
        r.count === shipped.length &&
        near(r.total, total) &&
        bench.summaryWrites.length === 1 &&
        bench.summaryWrites[0].key === 'shipped_summary' &&
        near(bench.summaryWrites[0].total, total)
      );
    },
  },
];

function LUSERS_TIER(id: string): string {
  return LUSERS.find((u) => u.id === id)?.tier ?? '';
}
