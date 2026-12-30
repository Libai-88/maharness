// evals/codemode/dataset-large.ts —— Code-Mode 大中间载荷基准数据集（长正文/多页流水/长规格）
import type { ToolDef } from '../../kernel/types';
import type { BenchContext } from './dataset';
export interface LargeDoc {
  id: string;
  title: string;
  tags: string[];
  value: number;
  content: string;
}

export interface LargeOrder {
  id: string;
  region: string;
  status: 'paid' | 'pending' | 'shipped' | 'refunded';
  amount: number;
  buyer: string;
  note: string;
}

export interface LargeProduct {
  id: string;
  category: string;
  price: number;
  spec: string;
}

export interface LargeUser {
  id: string;
  name: string;
  tier: 'gold' | 'silver' | 'bronze';
  city: string;
  bio: string;
}

const FILLER_CLAUSES = [
  '本次季度巡检围绕分布式存储节点展开，现场记录显示机柜温度、磁盘寿命与网络抖动指标均在预期区间内波动',
  '运维团队对跨机房同步链路做了抽样压测，批次确认延迟中位数保持稳定，未发现持续丢包或异常重传队列堆积',
  '供应链侧反馈上游元器件交期有所缩短，但部分定制接口模块仍需提前两周锁定排产计划以规避产线空转',
  '安全审计小组抽查了权限变更流水与堡垒机登录日志，所有高危操作均关联了有效的工单号与双人复核签名',
  '客户成功部门汇总了企业版试用反馈，多数技术负责人关注高并发写入吞吐与故障切换时的数据一致性窗口',
  '财务对账系统完成了本月度交叉核验，应收账款账龄结构健康，坏账计提比例较上一季度未出现明显抬升',
];

const TAGS = ['storage', 'compute', 'network', 'energy', 'magpie'];
const REGIONS = ['华东', '华北', '华南', '西南'];
const STATUSES: LargeOrder['status'][] = ['paid', 'pending', 'shipped', 'refunded'];
const PRODUCT_CATS = ['gateway', 'sensor', 'server', 'storage', 'power', 'display'];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function makeLongText(seed: number, extraTokens: string[]): string {
  const parts: string[] = [];
  for (let i = 0; i < 18; i++) {
    parts.push(FILLER_CLAUSES[(seed + i) % FILLER_CLAUSES.length]);
    if (i % 5 === seed % 5) parts.push(extraTokens[i % extraTokens.length] || '常规记录');
  }
  return `${parts.join('；')}。`;
}

export const LDOCS: LargeDoc[] = Array.from({ length: 24 }, (_, i) => {
  const idx = i + 1;
  const id = `LD${String(idx).padStart(2, '0')}`;
  const extra: string[] = [];
  if (idx % 4 === 0 || idx % 7 === 0) extra.push('nebula-token');
  if (idx % 3 === 0) extra.push('magpie throughput throughput');
  return {
    id,
    title: `第 ${idx} 期基础设施运行评估专报`,
    tags: TAGS[idx % TAGS.length] === 'storage' ? ['storage'] : [TAGS[idx % TAGS.length], idx % 2 === 0 ? 'storage' : 'compute'],
    value: round2(120 + idx * 13.37),
    content: makeLongText(idx, extra),
  };
});

export const LORDERS: LargeOrder[] = Array.from({ length: 288 }, (_, i) => {
  const idx = i + 1;
  const amount = round2(35 + ((idx * 37) % 420) + (idx % 10) * 0.5);
  return {
    id: `LO${String(idx).padStart(4, '0')}`,
    region: REGIONS[idx % REGIONS.length],
    status: STATUSES[(idx * 7 + Math.floor(idx / 5)) % STATUSES.length],
    amount,
    buyer: `LU${String((idx % 40) + 1).padStart(2, '0')}`,
    note: `包裹由${REGIONS[idx % REGIONS.length]}分拨中心发出，承运商已核对外箱封签与防潮袋完整性，预计两个工作日内完成末端派送，签收后需保留外包装七天以便售后追溯批次条码与质检报告编号`,
  };
});

export const LPRODUCTS: LargeProduct[] = PRODUCT_CATS.flatMap((cat, ci) =>
  Array.from({ length: 8 }, (_, pi) => {
    const idx = ci * 8 + pi + 1;
    const ip68 = (idx * 5) % 7 < 3;
    return {
      id: `LP${String(idx).padStart(3, '0')}`,
      category: cat,
      price: round2(199 + ((idx * 89) % 1800) + ci * 17),
      spec: `工业级${cat}设备采用铝合金一体化外壳与无风扇被动散热结构，工作温度范围零下二十摄氏度至六十摄氏度，防护等级为${ip68 ? 'IP68（支持水下短时浸泡）' : 'IP54（防尘防溅水）'}，支持双千兆以太网冗余供电与宽压直流输入，整机平均无故障运行时间标称六万小时，提供三年原厂质保与远程固件升级通道`,
    };
  }),
);

export const LUSERS: LargeUser[] = Array.from({ length: 40 }, (_, i) => {
  const idx = i + 1;
  return {
    id: `LU${String(idx).padStart(2, '0')}`,
    name: `客户${idx}号`,
    tier: idx % 4 === 0 ? 'gold' : idx % 2 === 0 ? 'silver' : 'bronze',
    city: REGIONS[idx % REGIONS.length] === '华北' ? '北京' : REGIONS[idx % REGIONS.length] === '华东' ? '上海' : '成都',
    bio: '该企业客户主要从事智能制造与精密零部件加工业务，近三年持续采购标准传感模组与边缘网关产品，采购周期稳定且回款记录良好，技术对接人具备自动化产线集成经验',
  };
});

export function buildLargeLeafTools(ctx: BenchContext): ToolDef[] {
  return [
    {
      name: 'search_large_docs',
      version: '1.0.0',
      description: '按关键词检索长文档标题、正文或标签，返回匹配摘要列表（只含 id/title/tags，不含全文 content）。',
      permissions: ['workspace.read'],
      sideEffect: 'read',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const q = String((raw as { query?: string }).query ?? '');
        const docs = LDOCS.filter(
          (d) => d.title.includes(q) || d.content.includes(q) || d.tags.some((t) => t.toLowerCase() === q.toLowerCase()),
        ).map((d) => ({ id: d.id, title: d.title, tags: d.tags }));
        return { ok: true, data: { docs, total: docs.length } };
      },
    },
    {
      name: 'read_large_doc',
      version: '1.0.0',
      description: '按 id 读取单篇长文档全文（含 content 与 value、tags）；id 不存在时返回 ok:false。',
      permissions: ['workspace.read'],
      sideEffect: 'read',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const id = String((raw as { id?: string }).id);
        const doc = LDOCS.find((d) => d.id === id);
        if (!doc)
          return { ok: false, error: `长文档不存在: ${id}`, failure: { code: 'NOT_FOUND', retryable: false, outcome: 'not_started' } };
        return { ok: true, data: doc };
      },
    },
    {
      name: 'query_large_orders',
      version: '1.0.0',
      description:
        '分页拉取全量订单流水（无过滤参数，每页固定 12 条，返回 { items, total, page, pageSize, totalPages }，需遍历 1..totalPages 才能拿全）。',
      permissions: ['workspace.read'],
      sideEffect: 'read',
      parameters: { type: 'object', properties: { page: { type: 'number' } }, required: ['page'] },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const pageSize = 12;
        const totalPages = Math.ceil(LORDERS.length / pageSize);
        const page = Math.max(1, Math.min(totalPages, Math.floor(Number((raw as { page?: number }).page ?? 1))));
        const items = LORDERS.slice((page - 1) * pageSize, page * pageSize);
        return { ok: true, data: { items, total: LORDERS.length, page, pageSize, totalPages } };
      },
    },
    {
      name: 'list_large_products',
      version: '1.0.0',
      description: '按指定 category（gateway/sensor/server/storage/power/display）列出该类全部商品的完整规格 spec 与价格。',
      permissions: ['workspace.read'],
      sideEffect: 'read',
      parameters: { type: 'object', properties: { category: { type: 'string' } }, required: ['category'] },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const cat = String((raw as { category?: string }).category ?? '');
        return { ok: true, data: { items: LPRODUCTS.filter((p) => p.category === cat) } };
      },
    },
    {
      name: 'lookup_large_user',
      version: '1.0.0',
      description: '按用户 id 查询买家详情（tier 等级为 gold/silver/bronze，含长简介 bio）。',
      permissions: ['workspace.read'],
      sideEffect: 'read',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const id = String((raw as { id?: string }).id);
        const user = LUSERS.find((u) => u.id === id);
        if (!user)
          return { ok: false, error: `用户不存在: ${id}`, failure: { code: 'NOT_FOUND', retryable: false, outcome: 'not_started' } };
        return { ok: true, data: user };
      },
    },
    {
      name: 'record_large_summary',
      version: '1.0.0',
      description: '写入一条汇总台账记录（写副作用工具），参数为 key、count、total。',
      permissions: ['workspace.write'],
      sideEffect: 'external',
      parameters: {
        type: 'object',
        properties: { key: { type: 'string' }, count: { type: 'number' }, total: { type: 'number' } },
        required: ['key', 'count', 'total'],
      },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const a = raw as { key: string; count: number; total: number };
        ctx.summaryWrites.push({ key: String(a.key), total: Number(a.total) });
        return { ok: true, data: { recorded: true, key: String(a.key) } };
      },
    },
  ];
}
