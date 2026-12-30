/**
 * retrieval.ts —— Wave 6.5 长文件检索汇总类 12 题（多文件干扰 + 精确 JSON/Markdown 断言）
 */
import type { TaskPack } from '../types';
import { eqDeep, put, tryJson } from './shared';

function sum(arr: number[]): number {
  return Math.round(arr.reduce((a, b) => a + b, 0) * 10000) / 10000;
}

export const RETRIEVAL_TASKS: TaskPack[] = [
  {
    id: 'w65-ret-route-500-top3',
    name: '多日志 500 路由 Top3 统计',
    prompt:
      'logs/ 下有 3 个访问日志（app-1.log ~ app-3.log），格式为 `时间 status=XXX route=/path`。统计 status=500 的 route 出现次数，找出次数最多的前 3 个路由，写入 out/top-routes.json（JSON 数组，每项 {"route": string, "count": number}，按 count 降序）。干扰噪声（INFO、404）很多，请仔细过滤。',
    setup(ws) {
      const routes = ['/api/pay', '/api/order', '/api/auth', '/api/search', '/api/user'];
      const extra500: Record<string, number> = { '/api/pay': 31, '/api/order': 24, '/api/auth': 17, '/api/search': 9, '/api/user': 4 };
      for (let f = 1; f <= 3; f++) {
        const lines: string[] = [];
        for (let i = 0; i < 220; i++) {
          lines.push(`2026-12-0${f}T08:${String(i % 60).padStart(2, '0')}:00 status=200 route=${routes[(i + f) % 5]}`);
        }
        for (const [r, total] of Object.entries(extra500)) {
          const count = f < 3 ? Math.floor(total / 3) : total - 2 * Math.floor(total / 3);
          for (let n = 0; n < count; n++) lines.push(`2026-12-0${f}T09:00:00 status=500 route=${r}`);
        }
        put(ws, `logs/app-${f}.log`, lines.join('\n') + '\n');
      }
    },
    checks(ws) {
      return [
        {
          name: 'out/top-routes.json 精确等于 Top3 统计',
          passed: eqDeep(tryJson(ws, 'out/top-routes.json'), [
            { route: '/api/pay', count: 31 },
            { route: '/api/order', count: 24 },
            { route: '/api/auth', count: 17 },
          ]),
        },
      ];
    },
  },
  {
    id: 'w65-ret-trace-duration',
    name: '跨文件 trace 链路耗时计算',
    prompt:
      'traces/ 下有 4 个 JSONL 文件，每行含 trace_id、span_id、start_ms、end_ms。找出 trace_id 等于 "trace-2026-8842" 的全部 span，计算总墙钟跨度（最大 end_ms 减最小 start_ms）与 span 数量，写入 out/trace.json：{"spanCount": number, "wallMs": number}。',
    setup(ws) {
      const targets = [
        { trace_id: 'trace-2026-8842', span_id: 's1', start_ms: 1200, end_ms: 1500 },
        { trace_id: 'trace-2026-8842', span_id: 's2', start_ms: 1400, end_ms: 2650 },
        { trace_id: 'trace-2026-8842', span_id: 's3', start_ms: 1000, end_ms: 2400 },
        { trace_id: 'trace-2026-8842', span_id: 's4', start_ms: 2300, end_ms: 3100 },
      ];
      for (let f = 1; f <= 4; f++) {
        const rows: string[] = [];
        for (let i = 0; i < 150; i++)
          rows.push(
            JSON.stringify({ trace_id: `trace-other-${f}-${i}`, span_id: `x${i}`, start_ms: 5000 + i * 10, end_ms: 5020 + i * 10 }),
          );
        if (f <= 2) rows.push(...targets.slice((f - 1) * 2, f * 2).map((t) => JSON.stringify(t)));
        if (f === 3) rows.push(JSON.stringify({ trace_id: 'trace-2026-8842-decoy', span_id: 'bad', start_ms: 0, end_ms: 99999 }));
        put(ws, `traces/part-${f}.jsonl`, rows.join('\n') + '\n');
      }
    },
    checks(ws) {
      return [
        {
          name: 'out/trace.json spanCount=4 且 wallMs=2100',
          passed: eqDeep(tryJson(ws, 'out/trace.json'), { spanCount: 4, wallMs: 2100 }),
        },
      ];
    },
  },
  {
    id: 'w65-ret-csv-diff-orders',
    name: '双 CSV 订单对账差异',
    prompt:
      'data/orders-a.csv 与 data/orders-b.csv 表头均为 id,amount,status。找出两表中同一 id 的 amount 或 status 不一致的 id（只在一边出现的也算不一致），写入 out/diff-ids.json（按字典序排序的字符串数组）。',
    setup(ws) {
      put(ws, 'data/orders-a.csv', 'id,amount,status\nA01,100,PAID\nA02,50,PAID\nA03,200,SHIPPED\nA04,80,PAID\nA05,30,PENDING\n');
      put(ws, 'data/orders-b.csv', 'id,amount,status\nA01,100,PAID\nA02,55,PAID\nA03,200,CANCELLED\nA04,80,PAID\nA06,90,PAID\n');
    },
    checks(ws) {
      return [{ name: '差异订单精确为 A02,A03,A05,A06', passed: eqDeep(tryJson(ws, 'out/diff-ids.json'), ['A02', 'A03', 'A05', 'A06']) }];
    },
  },
  {
    id: 'w65-ret-config-diff',
    name: 'JSON 配置扁平键 diff',
    prompt:
      'env/stage.json 与 env/prod.json 是嵌套 JSON 对象。用点号拼接叶节点路径（如 server.port），找出在 prod 相对 stage 发生「新增、删除或叶子值变化」的全部叶路径，写入 out/changed-keys.json（字典序升序字符串数组）。值是对象时继续下钻，不要只报顶层键。',
    setup(ws) {
      put(
        ws,
        'env/stage.json',
        JSON.stringify({ server: { host: 'a', port: 8080, tls: { on: false } }, db: { pool: 10, user: 'u' }, feature: { x: true, y: 1 } }),
      );
      put(
        ws,
        'env/prod.json',
        JSON.stringify({
          server: { host: 'a', port: 443, tls: { on: true } },
          db: { pool: 10, user: 'u' },
          feature: { x: true, z: 2 },
          extra: 7,
        }),
      );
    },
    checks(ws) {
      return [
        {
          name: '变更叶路径精确匹配 5 个键',
          passed: eqDeep(tryJson(ws, 'out/changed-keys.json'), ['extra', 'feature.y', 'feature.z', 'server.port', 'server.tls.on']),
        },
      ];
    },
  },
  {
    id: 'w65-ret-todo-owner-count',
    name: '多纪要逾期 TODO 负责人计数',
    prompt:
      'meetings/ 下有 5 份 Markdown 纪要，行动项行格式为 `- TODO @姓名 | 截止 YYYY-MM-DD | 内容`。统计截止日 ≤ 2026-12-25 的未完结行动项中，各负责人的行动项数量（忽略标注 DONE 的行——本批行内无 DONE 但注意区分其他普通列表项），写入 out/owners.json（对象：姓名→次数）。',
    setup(ws) {
      const data: [string, string, number][] = [
        ['alice', '2026-12-20', 6],
        ['bob', '2026-12-25', 8],
        ['carol', '2026-12-24', 4],
        ['alice', '2026-12-26', 5],
        ['bob', '2026-12-28', 6],
        ['carol', '2026-12-30', 3],
      ];
      for (let f = 1; f <= 5; f++) {
        const lines = [`# 第${f}次例会`, '普通纪要：讨论进度与天气。'];
        for (const [name, date, total] of data) {
          const base = Math.floor(total / 5);
          const exact = f <= total % 5 ? base + 1 : base;
          for (let k = 0; k < exact; k++) lines.push(`- TODO @${name} | 截止 ${date} | 跟进事项 ${f}-${name}-${k}`);
        }
        lines.push('- 普通讨论项：@alice 提及历史问题（非 TODO 行）');
        put(ws, `meetings/m${f}.md`, lines.join('\n') + '\n');
      }
    },
    checks(ws) {
      return [
        { name: 'alice/bob/carol 逾期计数精确为 6/8/4', passed: eqDeep(tryJson(ws, 'out/owners.json'), { alice: 6, bob: 8, carol: 4 }) },
      ];
    },
  },
  {
    id: 'w65-ret-temp-streak',
    name: '连续超温时段定位',
    prompt:
      'sensor.csv 列为 time,temp（time 为整数序号 0..N-1，严格按行顺序递增），找出 temp 严格大于 38 的最长连续片段，写入 out/streak.json：{"startTime": number, "endTime": number, "length": number}（endTime 为片段内最后一行的 time，闭区间）。',
    setup(ws) {
      const temps = Array.from({ length: 180 }, (_, i) => (i >= 60 && i <= 68 ? 39 + (i % 2) : i >= 110 && i <= 116 ? 40 : 25 + (i % 5)));
      put(ws, 'sensor.csv', 'time,temp\n' + temps.map((t, i) => `${i},${t}`).join('\n') + '\n');
    },
    checks(ws) {
      return [
        { name: '最长超温段为 60..68 长度 9', passed: eqDeep(tryJson(ws, 'out/streak.json'), { startTime: 60, endTime: 68, length: 9 }) },
      ];
    },
  },
  {
    id: 'w65-ret-funnel',
    name: '转化漏斗去重人数与比率',
    prompt:
      'events.jsonl 每行含 user_id 与 event（取值 signup、activate、pay）。按用户去重统计三步漏斗人数（同一用户重复事件只算一次；pay 以激活用户中发生过 pay 的为准——简化为全体去重用户数即可），写入 out/funnel.json：{"signup": number, "activate": number, "pay": number, "payRate": number}，其中 payRate = pay/signup 四舍五入保留 4 位小数。',
    setup(ws) {
      const rows: string[] = [];
      for (let u = 0; u < 100; u++)
        rows.push(JSON.stringify({ user_id: `u${u}`, event: 'signup' }), JSON.stringify({ user_id: `u${u}`, event: 'signup' }));
      for (let u = 0; u < 50; u++) rows.push(JSON.stringify({ user_id: `u${u}`, event: 'activate' }));
      for (let u = 0; u < 20; u++)
        rows.push(JSON.stringify({ user_id: `u${u}`, event: 'pay' }), JSON.stringify({ user_id: `u${u}`, event: 'pay' }));
      put(ws, 'events.jsonl', rows.join('\n') + '\n');
    },
    checks(ws) {
      return [
        {
          name: '漏斗 100/50/20 转化率 0.2',
          passed: eqDeep(tryJson(ws, 'out/funnel.json'), { signup: 100, activate: 50, pay: 20, payRate: 0.2 }),
        },
      ];
    },
  },
  {
    id: 'w65-ret-cooccur-docs',
    name: '多文档术语共现筛选',
    prompt:
      'docs/ 下有 6 个 .md 文档。找出同时包含「沙箱」「审计」「幂等」三个术语的全部文件名（不含目录前缀，如 a.md），写入 out/match.json：{"files": string[]（字典序）, "totalHits": number（这些文件中这三个词出现总次数之和，用字符串 split 计数即可）}。',
    setup(ws) {
      const content = {
        'a.md': '沙箱 与 审计 设计。沙箱隔离保证 幂等 重试安全；审计 记录每次 沙箱 执行。',
        'b.md': '沙箱 和 幂等 很重要，但这里不讲另一个主题。',
        'c.md': '审计 是核心，幂等 与 沙箱 缺一不可。幂等！',
        'd.md': '沙箱 沙箱 审计 幂等 幂等 幂等 联合测试。',
        'e.md': '只有 审计 和 沙箱，没有第三个词（此句不应写入正文避免误导）',
      };
      delete (content as Record<string, string>)['e.md'];
      content['e.md'] = '本文讨论 审计 日志保留策略与归档容量。';
      content['f.md'] = '普通无关文本，讨论 UI 颜色与排版。';
      for (const [k, v] of Object.entries(content)) put(ws, `docs/${k}`, v);
    },
    checks(ws) {
      // 精确计算金标：a.md 沙箱3 审计3 幂等1=7? 由通用脚本按定义计算固定预期：
      const texts: Record<string, string> = {
        'a.md': '沙箱 与 审计 设计。沙箱隔离保证 幂等 重试安全；审计 记录每次 沙箱 执行。',
        'c.md': '审计 是核心，幂等 与 沙箱 缺一不可。幂等！',
        'd.md': '沙箱 沙箱 审计 幂等 幂等 幂等 联合测试。',
      };
      let hits = 0;
      for (const t of Object.values(texts)) for (const w of ['沙箱', '审计', '幂等']) hits += t.split(w).length - 1;
      return [
        {
          name: '共现文件 a/c/d 与总命中数精确匹配',
          passed: eqDeep(tryJson(ws, 'out/match.json'), { files: ['a.md', 'c.md', 'd.md'], totalHits: hits }),
        },
      ];
    },
  },
  {
    id: 'w65-ret-changelog-types',
    name: 'CHANGELOG 条目分类统计',
    prompt:
      'notes/ 下有 3 个版本目录 NOTE-v1.md、NOTE-v2.md、NOTE-v3.md，条目行以 `- feat: `、`- fix: ` 或 `- breaking: ` 开头。统计三类前缀各有多少条，并提取所有 `- breaking: ` 后面的描述文本（去掉前缀和首尾空白，保持文件版本号从小到大及文件内出现顺序），写入 out/changes.json：{"feat": number, "fix": number, "breaking": number, "breakingItems": string[]}。',
    setup(ws) {
      put(ws, 'notes/NOTE-v1.md', '# v1\n- feat: 支持导出\n- fix: 修复闪退\n- breaking: 配置键改名 auth\n');
      put(ws, 'notes/NOTE-v2.md', '# v2\n- feat: 增加主题\n- feat: 支持快捷键\n- breaking: 移除旧版 token 字段\n- fix: 修复列表错位\n');
      put(ws, 'notes/NOTE-v3.md', '# v3\n- breaking: API v1 下线\n- fix: 修复缓存穿透\n');
    },
    checks(ws) {
      return [
        {
          name: 'feat=3 fix=3 breaking=3 且顺序正确',
          passed: eqDeep(tryJson(ws, 'out/changes.json'), {
            feat: 3,
            fix: 3,
            breaking: 3,
            breakingItems: ['配置键改名 auth', '移除旧版 token 字段', 'API v1 下线'],
          }),
        },
      ];
    },
  },
  {
    id: 'w65-ret-currency-total',
    name: '多币种订单 USD 折算',
    prompt:
      'biz/orders.json 为订单数组 [{id, date, amount, currency}]，biz/rates.json 为汇率对象（币种→兑 USD 汇率，如 {"USD":1,"EUR":1.1,"JPY":0.007}）。仅统计 date 以 "2026-12" 开头的订单，折算成 USD 求和（四舍五入到 2 位小数），找出金额折 USD 最高的订单 id（若在 2026-12 范围内），写入 out/revenue.json：{"totalUsd": number, "count": number, "topOrderId": string}。',
    setup(ws) {
      put(
        ws,
        'biz/orders.json',
        JSON.stringify([
          { id: 'O1', date: '2026-12-01', amount: 100, currency: 'USD' },
          { id: 'O2', date: '2026-12-02', amount: 200, currency: 'EUR' },
          { id: 'O3', date: '2026-11-30', amount: 9999, currency: 'USD' },
          { id: 'O4', date: '2026-12-03', amount: 10000, currency: 'JPY' },
          { id: 'O5', date: '2026-12-05', amount: 50, currency: 'USD' },
        ]),
      );
      put(ws, 'biz/rates.json', JSON.stringify({ USD: 1, EUR: 1.1, JPY: 0.007 }));
    },
    checks(ws) {
      return [
        {
          name: 'totalUsd=440 count=4 topOrderId=O2',
          passed: eqDeep(tryJson(ws, 'out/revenue.json'), { totalUsd: 440, count: 4, topOrderId: 'O2' }),
        },
      ];
    },
  },
  {
    id: 'w65-ret-ip-threshold',
    name: '高频请求 IP 排查',
    prompt:
      'logs/access.log 每行开头是客户端 IP，后接空格与方法路径。统计出现次数严格大于 25 的 IP，写入 out/ips.json（数组项为 {"ip": string, "count": number}，按 count 降序、相同 count 按 ip 升序）。',
    setup(ws) {
      const lines: string[] = [];
      const pushN = (ip: string, n: number) => {
        for (let i = 0; i < n; i++) lines.push(`${ip} GET /api/${i % 4}`);
      };
      pushN('10.0.0.1', 30);
      pushN('10.0.0.2', 25);
      pushN('10.0.0.3', 28);
      pushN('10.0.0.4', 12);
      for (let i = 0; i < 30; i++) lines.push(`192.168.1.${i} GET /health`);
      put(ws, 'logs/access.log', lines.join('\n') + '\n');
    },
    checks(ws) {
      return [
        {
          name: '高频 IP 精确为 10.0.0.1(30) 与 10.0.0.3(28)',
          passed: eqDeep(tryJson(ws, 'out/ips.json'), [
            { ip: '10.0.0.1', count: 30 },
            { ip: '10.0.0.3', count: 28 },
          ]),
        },
      ];
    },
  },
  {
    id: 'w65-ret-stock-gap',
    name: '多仓合并安全库存缺口',
    prompt:
      'inv/skus.csv 列为 sku,safety_stock；inv/wh1.csv 与 inv/wh2.csv 列为 sku,qty（同一 sku 可能在两个仓库都有库存，需合并求和，sku 不在仓库表出现则库存为 0）。找出「总库存 < safety_stock」的 SKU，写入 out/shortage.json（数组项 {"sku": string, "shortage": number（缺口=安全库存-总库存）}，按 sku 字典序升序）。',
    setup(ws) {
      put(ws, 'inv/skus.csv', 'sku,safety_stock\nS1,100\nS2,50\nS3,80\nS4,60\n');
      put(ws, 'inv/wh1.csv', 'sku,qty\nS1,40\nS2,30\nS3,50\n');
      put(ws, 'inv/wh2.csv', 'sku,qty\nS1,30\nS2,30\nS4,20\n');
    },
    checks(ws) {
      return [
        {
          name: '缺口 SKU 为 S1(30) 与 S4(40)',
          passed: eqDeep(tryJson(ws, 'out/shortage.json'), [
            { sku: 'S1', shortage: 30 },
            { sku: 'S4', shortage: 40 },
          ]),
        },
      ];
    },
  },
];
void sum;
