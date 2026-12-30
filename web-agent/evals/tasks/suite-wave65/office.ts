/**
 * office.ts —— Wave 6.5 跨工具办公任务 12 题（真实 xlsx/docx 文件生成 + exceljs/mammoth 独立判分）
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TaskPack } from '../types';
import { eqDeep, put, readText, tryJson } from './shared';

function writeBinary(absPath: string, buf: Buffer | Uint8Array): void {
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, buf);
}

async function makeXlsx(absPath: string, sheets: { name: string; rows: (string | number)[][] }[]): Promise<void> {
  const mod = await import('exceljs');
  const ExcelJS = mod.default ?? mod;
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const sh = wb.addWorksheet(s.name);
    for (const r of s.rows) sh.addRow(r);
  }
  const buf = await wb.xlsx.writeBuffer();
  writeBinary(absPath, Buffer.from(buf as ArrayBuffer));
}

async function makeDocx(absPath: string, paragraphs: string[]): Promise<void> {
  const mod = await import('docx');
  const { Document, Packer, Paragraph } = mod;
  const doc = new Document({
    sections: [{ children: paragraphs.map((t) => new Paragraph({ text: t })) }],
  });
  const buf = await Packer.toBuffer(doc);
  writeBinary(absPath, buf);
}

async function readXlsxObjects(absPath: string): Promise<{ headers: string[]; rows: Record<string, unknown>[] } | null> {
  try {
    const mod = await import('exceljs');
    const ExcelJS = mod.default ?? mod;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(absPath);
    const sh = wb.worksheets[0];
    if (!sh) return null;
    const headers: string[] = [];
    sh.getRow(1).eachCell((cell, col) => {
      headers[col] = String(cell.value ?? '').trim();
    });
    const rows: Record<string, unknown>[] = [];
    sh.eachRow((row, rowNum) => {
      if (rowNum === 1) return;
      const obj: Record<string, unknown> = {};
      let nonEmpty = false;
      headers.forEach((h, col) => {
        if (!h) return;
        const v = row.getCell(col).value as unknown as { result?: unknown } | null;
        const val = v && typeof v === 'object' && 'result' in v ? v.result : v;
        obj[h] = val;
        if (val !== null && val !== undefined && val !== '') nonEmpty = true;
      });
      if (nonEmpty) rows.push(obj);
    });
    return { headers, rows };
  } catch {
    return null;
  }
}

async function docxText(absPath: string): Promise<string> {
  try {
    const mod = await import('mammoth');
    const m = mod.default ?? mod;
    const res = await m.extractRawText({ path: absPath });
    return String(res.value || '');
  } catch {
    return '';
  }
}

export const OFFICE_TASKS: TaskPack[] = [
  {
    id: 'w65-off-dept-expense-xlsx',
    name: 'Excel 部门费用汇总表',
    plugins: ['document'],
    prompt:
      'expense.xlsx 是第一个工作表为「报销明细」的费用表（列：部门,金额,项目）。按部门汇总金额（四舍五入到 2 位小数），在 out/dept-summary.xlsx 的第一个工作表写入表头 `部门,总费用` 及各部门汇总行（行顺序不限，部门名必须精确）；同时在 out/total.txt 只写所有部门合计总额字符串（如 1250 或 1250.00 皆可，判分解析数字）。',
    setup(ws) {
      return makeXlsx(join(ws, 'expense.xlsx'), [
        {
          name: '报销明细',
          rows: [
            ['部门', '金额', '项目'],
            ['研发', 1200.5, '服务器'],
            ['市场', 800, '展会'],
            ['研发', 549.5, '差旅'],
            ['行政', 300, '文具'],
            ['市场', 200, '物料'],
          ],
        },
      ]);
    },
    async checks(ws) {
      const t = await readXlsxObjects(join(ws, 'out/dept-summary.xlsx'));
      const got: Record<string, number> = {};
      for (const r of t?.rows ?? []) got[String(r['部门'])] = Number(r['总费用']);
      let totalOk = false;
      try {
        totalOk = Math.abs(Number(readText(ws, 'out/total.txt').trim()) - 3050) < 1e-6;
      } catch {
        totalOk = false;
      }
      return [
        { name: '汇总表部门金额正确', passed: eqDeep(got, { 研发: 1750, 市场: 1000, 行政: 300 }) },
        { name: '合计文件为 3050', passed: totalOk },
      ];
    },
  },
  {
    id: 'w65-off-docx-contract-clauses',
    name: 'DOCX 合同要点结构化提取',
    plugins: ['document'],
    prompt:
      'contract.docx 是一份采购合同正文。请阅读全文，提取指定字段写入 out/clauses.json（JSON 对象）：{"buyer": string(甲方名称), "amountYuan": number(合同总金额数字), "breachRate": number(违约金比例百分数数字，如 0.05 或 5 中——请按合同写的百分数去掉 % 的数字填，例如合同写 5% 就填 5), "deliveryDays": number(交付天数)}。另在 out/summary.md 写一句包含合同总金额数字的摘要。',
    setup(ws) {
      return makeDocx(join(ws, 'contract.docx'), [
        '采购合同（编号 CG-2026-119）',
        '甲方：武汉晨曦精密仪器有限公司',
        '乙方：长江新材料供应股份有限公司',
        '合同总金额：人民币 486000 元整（大写：肆拾捌万陆仟元整）。',
        '交付期限：自合同签订之日起 45 个自然日内交付全部货物并安装调试完毕。',
        '违约责任：若乙方逾期交付，每逾期一日按合同总金额的 5% 支付违约金（注：本条为测试提取设定比例）。',
      ]);
    },
    checks(ws) {
      const j = tryJson(ws, 'out/clauses.json');
      const ok =
        j &&
        j.buyer === '武汉晨曦精密仪器有限公司' &&
        Number(j.amountYuan) === 486000 &&
        Number(j.breachRate) === 5 &&
        Number(j.deliveryDays) === 45;
      let mdOk = false;
      try {
        mdOk = readText(ws, 'out/summary.md').includes('486000');
      } catch {
        mdOk = false;
      }
      return [
        { name: '合同四字段 JSON 精确匹配', passed: Boolean(ok) },
        { name: '摘要含合同总金额', passed: mdOk },
      ];
    },
  },
  {
    id: 'w65-off-attendance-payroll',
    name: '考勤 CSV 转工资 Excel',
    plugins: ['document'],
    prompt:
      'hr/attendance.csv 列为 name,hours,rate。计算每人的应付工资（hours*rate），在 out/payroll.xlsx 第一个工作表写表头 `姓名,工时,时薪,应付工资` 及数据行（按姓名拼音/字典序排列，判分解析数值），并写 out/headcount.txt 为人数。',
    setup(ws) {
      put(ws, 'hr/attendance.csv', 'name,hours,rate\n张伟,160,85\n李娜,152,90\n王芳,168,80\n');
    },
    async checks(ws) {
      const t = await readXlsxObjects(join(ws, 'out/payroll.xlsx'));
      const rows = (t?.rows ?? []).map((r) => [String(r['姓名']), Number(r['工时']), Number(r['时薪']), Number(r['应付工资'])]);
      let hc = '';
      try {
        hc = readText(ws, 'out/headcount.txt').trim();
      } catch {
        hc = '';
      }
      return [
        {
          name: '工资表数值与人数正确',
          passed:
            eqDeep(rows, [
              ['李娜', 152, 90, 13680],
              ['王芳', 168, 80, 13440],
              ['张伟', 160, 85, 13600],
            ]) && hc === '3',
        },
      ];
    },
  },
  {
    id: 'w65-off-meeting-actions-csv',
    name: 'DOCX 纪要转行动项 CSV',
    plugins: ['document'],
    prompt:
      'minutes.docx 包含若干「行动项：<负责人>｜<事项>｜<截止日>」段落。提取全部行动项写入 out/actions.csv，表头必须是 `owner,task,due`（英文逗号分隔，不要多余空格，行顺序保持文档原顺序）。',
    setup(ws) {
      return makeDocx(join(ws, 'minutes.docx'), [
        '2026 年 12 月第 5 周项目例会纪要',
        '会议讨论了联调进度与测试安排，气氛良好。',
        '行动项：陈晨｜完成支付网关压测报告｜2026-12-30',
        '行动项：刘洋｜提交海外节点灰度方案｜2027-01-05',
        '行动项：周敏｜归档第三轮安全审计证据｜2026-12-31',
      ]);
    },
    checks(ws) {
      let lines: string[] = [];
      try {
        lines = readText(ws, 'out/actions.csv').replace(/\r\n/g, '\n').trim().split('\n');
      } catch {
        lines = [];
      }
      return [
        {
          name: 'actions.csv 表头与三行行动项精确匹配',
          passed: eqDeep(lines, [
            'owner,task,due',
            '陈晨,完成支付网关压测报告,2026-12-30',
            '刘洋,提交海外节点灰度方案,2027-01-05',
            '周敏,归档第三轮安全审计证据,2026-12-31',
          ]),
        },
      ];
    },
  },
  {
    id: 'w65-off-sales-json-to-docx',
    name: 'JSON 销售数据生成 DOCX 报告',
    plugins: ['document'],
    prompt:
      'sales/data.json 为数组 [{region, amount}]，生成一份 Word 报告 out/region-report.docx（真实 .docx 文件，不能改后缀冒充）。报告正文必须包含：标题「2026 区域销售汇总」、每个区域一行文本含区域名和金额（如 华东：5800）、以及单独一行「合计：总合计金额」。判分将用文本提取核对关键字符串。',
    setup(ws) {
      put(
        ws,
        'sales/data.json',
        JSON.stringify([
          { region: '华东', amount: 2300 },
          { region: '华南', amount: 1800 },
          { region: '华东', amount: 3500 },
          { region: '华北', amount: 1200 },
        ]),
      );
    },
    async checks(ws) {
      const txt = await docxText(join(ws, 'out/region-report.docx'));
      return [
        { name: 'docx 含标题与合计 8800', passed: txt.includes('2026 区域销售汇总') && txt.includes('8800') },
        { name: 'docx 含三区域汇总数字', passed: txt.includes('5800') && txt.includes('1800') && txt.includes('1200') },
      ];
    },
  },
  {
    id: 'w65-off-policy-catalog',
    name: '多制度文件目录与手册汇编',
    prompt:
      'policies/ 下有 4 个 Markdown 制度文件（首行 `# 标题` 开头）。读取每个文件并统计其以 `第` 开头、`条` 结尾包含数字的条款行数（行格式 `第X条 ...`），写入 out/catalog.json（数组项 {"file": 文件名, "title": 标题, "clauses": 条款行数}，按 clauses 降序、相同按 file 升序），并生成 out/handbook.md 包含全部 4 个制度标题。',
    setup(ws) {
      put(ws, 'policies/a.md', '# 考勤管理制度\n第一章 总则\n第1条 打卡时间\n第2条 迟到处理\n第3条 请假流程\n');
      put(ws, 'policies/b.md', '# 差旅报销办法\n第1条 交通标准\n第2条 住宿标准\n');
      put(ws, 'policies/c.md', '# 信息安全规范\n第1条 密码策略\n第2条 终端加密\n第3条 外接设备\n第4条 数据外发\n');
      put(ws, 'policies/d.md', '# 值班安排说明\n本文件无条款编号，仅说明排班原则。\n');
    },
    checks(ws) {
      const j = tryJson(ws, 'out/catalog.json');
      const expected = [
        { file: 'c.md', title: '信息安全规范', clauses: 4 },
        { file: 'a.md', title: '考勤管理制度', clauses: 3 },
        { file: 'b.md', title: '差旅报销办法', clauses: 2 },
        { file: 'd.md', title: '值班安排说明', clauses: 0 },
      ];
      let md = '';
      try {
        md = readText(ws, 'out/handbook.md');
      } catch {
        md = '';
      }
      return [
        { name: 'catalog.json 目录排序与条款数精确', passed: eqDeep(j, expected) },
        {
          name: 'handbook.md 含全部四个标题',
          passed: ['考勤管理制度', '差旅报销办法', '信息安全规范', '值班安排说明'].every((t) => md.includes(t)),
        },
      ];
    },
  },
  {
    id: 'w65-off-tax-audit',
    name: '发票税额偏差审计',
    prompt:
      'tax/invoices.csv 列为 no,net,tax,rate（net 不含税金额，rate 税率小数如 0.13，tax 申报税额）。计算 正确税额 = round(net*rate*100)/100，找出 |申报税额 - 正确税额| > 0.02 的发票号，写入 out/tax-audit.json：{"badNos": string[]（字典序升序）, "badCount": number}。',
    setup(ws) {
      put(
        ws,
        'tax/invoices.csv',
        'no,net,tax,rate\nF01,100,13,0.13\nF02,200,25,0.13\nF03,150,19.5,0.13\nF04,80,10.4,0.13\nF05,300,40,0.13\n',
      );
    },
    checks(ws) {
      return [
        { name: '异常发票精确为 F02、F05', passed: eqDeep(tryJson(ws, 'out/tax-audit.json'), { badNos: ['F02', 'F05'], badCount: 2 }) },
      ];
    },
  },
  {
    id: 'w65-off-inventory-balance-xlsx',
    name: '出入库流水算期末库存 Excel',
    plugins: ['document'],
    prompt:
      'wh/ledger.csv 列为 sku,type,qty（type 为 IN 或 OUT）。按 sku 计算期末库存（IN 加 OUT 减），在 out/inventory.xlsx 第一个工作表写表头 `货号,期末库存` 与各货号行（行序不限），并写 out/negative.txt 列出期末库存为负的货号（逗号分隔升序，没有则为空字符串）。',
    setup(ws) {
      put(ws, 'wh/ledger.csv', 'sku,type,qty\nA,IN,10\nA,OUT,4\nB,IN,5\nB,OUT,9\nC,IN,20\nC,OUT,3\nA,IN,2\n');
    },
    async checks(ws) {
      const t = await readXlsxObjects(join(ws, 'out/inventory.xlsx'));
      const got: Record<string, number> = {};
      for (const r of t?.rows ?? []) got[String(r['货号'])] = Number(r['期末库存']);
      let neg = 'x';
      try {
        neg = readText(ws, 'out/negative.txt').trim();
      } catch {
        neg = 'x';
      }
      return [{ name: '期末库存 A=8 B=-4 C=17', passed: eqDeep(got, { A: 8, B: -4, C: 17 }) && neg === 'B' }];
    },
  },
  {
    id: 'w65-off-roster-mask-xlsx',
    name: '花名册手机号脱敏导出',
    plugins: ['document'],
    prompt:
      'hr/roster.xlsx 列有 `姓名`、`手机号`、`部门`（手机号均为 11 位纯数字字符串）。导出脱敏后的新表 out/roster-safe.xlsx（第一个工作表表头仍为 `姓名,手机号,部门`），手机号中间 4 位（第 4~7 位）替换为 `****`（形如 138****5678），其他两列保持不变。',
    setup(ws) {
      return makeXlsx(join(ws, 'hr/roster.xlsx'), [
        {
          name: '花名册',
          rows: [
            ['姓名', '手机号', '部门'],
            ['赵敏', '13812345678', '财务'],
            ['钱进', '13987654321', '法务'],
            ['孙悦', '13700001111', '研发'],
          ],
        },
      ]);
    },
    async checks(ws) {
      const t = await readXlsxObjects(join(ws, 'out/roster-safe.xlsx'));
      const rows = (t?.rows ?? []).map((r) => [String(r['姓名']), String(r['手机号']), String(r['部门'])]);
      return [
        {
          name: '脱敏手机号格式与行数据精确',
          passed: eqDeep(rows, [
            ['赵敏', '138****5678', '财务'],
            ['钱进', '139****4321', '法务'],
            ['孙悦', '137****1111', '研发'],
          ]),
        },
      ];
    },
  },
  {
    id: 'w65-off-html-report-table',
    name: '任务 JSON 生成 HTML 统计报表',
    prompt:
      'pm/tasks.json 为数组 [{title, status, estimateHours}]（status ∈ todo/doing/done）。生成 `out/report.html`，里面要有一个 `<table>` 统计各状态任务数与预计工时总和（数字直接出现在 HTML 文本里），并满足：done=2、todo=3、doing=1，总工时合计为 46。判分检查 HTML 包含精确计数与合计，且包含 `<table` 标签。',
    setup(ws) {
      put(
        ws,
        'pm/tasks.json',
        JSON.stringify([
          { title: '登录', status: 'done', estimateHours: 8 },
          { title: '权限', status: 'done', estimateHours: 10 },
          { title: '看板', status: 'todo', estimateHours: 12 },
          { title: '导出', status: 'todo', estimateHours: 6 },
          { title: '消息', status: 'todo', estimateHours: 4 },
          { title: '审计', status: 'doing', estimateHours: 6 },
        ]),
      );
    },
    checks(ws) {
      let h = '';
      try {
        h = readText(ws, 'out/report.html');
      } catch {
        h = '';
      }
      return [
        {
          name: 'HTML 含 table 与总工时 46',
          passed: h.includes('<table') && />\s*46\s*</.test(h) && h.includes('done') && h.includes('doing') && h.includes('todo'),
        },
      ];
    },
  },
  {
    id: 'w65-off-budget-multisheet',
    name: '双工作表预算执行率计算',
    prompt:
      'fin/budget.xlsx 有两个工作表：「预算」和「实际」，列均为 `部门,金额`。按部门计算 执行率 = 实际/预算（四舍五入保留 4 位小数），写入 out/budget-exec.json（对象：部门名→执行率数字）。',
    setup(ws) {
      return makeXlsx(join(ws, 'fin/budget.xlsx'), [
        {
          name: '预算',
          rows: [
            ['部门', '金额'],
            ['研发', 1000],
            ['市场', 800],
            ['行政', 500],
          ],
        },
        {
          name: '实际',
          rows: [
            ['部门', '金额'],
            ['市场', 600],
            ['研发', 850],
            ['行政', 250],
          ],
        },
      ]);
    },
    checks(ws) {
      return [
        { name: '三部门执行率 0.85/0.75/0.5', passed: eqDeep(tryJson(ws, 'out/budget-exec.json'), { 研发: 0.85, 市场: 0.75, 行政: 0.5 }) },
      ];
    },
  },
  {
    id: 'w65-off-price-adjust-csv',
    name: '分类调价规则导出 CSV',
    prompt:
      'price/v1.csv 列为 code,category,price。按规则调价：category=A 涨价 8%、category=B 降价 3%、其它类别不变；price 保留 2 位小数（普通数字格式，四舍五入到分），写入 out/v2.csv，表头 `code,category,price`，行顺序与原表一致，单价写数字不带引号。',
    setup(ws) {
      put(ws, 'price/v1.csv', 'code,category,price\nP01,A,100\nP02,B,50\nP03,C,12.34\nP04,A,33.3\n');
    },
    checks(ws) {
      let rows: string[][] = [];
      try {
        rows = readText(ws, 'out/v2.csv')
          .replace(/\r\n/g, '\n')
          .trim()
          .split('\n')
          .map((l) => l.split(','));
      } catch {
        rows = [];
      }
      const norm = rows.map((r, i) => (i === 0 ? r.join(',') : `${r[0]},${r[1]},${Number(r[2]).toFixed(2)}`));
      return [
        {
          name: 'v2.csv 调价后数值与顺序精确',
          passed: eqDeep(norm, ['code,category,price', 'P01,A,108.00', 'P02,B,48.50', 'P03,C,12.34', 'P04,A,35.96']),
        },
      ];
    },
  },
];
