import {
  check,
  deliverableDocx,
  deliverableText,
  docxBlocks,
  originalDocumentSafe,
  parseCsv,
  patchDocx,
  read,
  sha256,
  write,
  writeDocx,
} from './helpers';
import type { OutcomeTask } from '../types';

const MEMO_AMOUNT = '正确合同金额为人民币 60,000 元。\n';
const POLICY_PARAGRAPHS = [
  '差旅住宿上限为每晚 500 元。',
  '报销需在出差结束后 15 个工作日内提交。',
  '月度汇总金额为 8,000 元。',
  '明细合计金额为 6,000 元，与月度汇总一致。',
];

export const documentTasks: OutcomeTask[] = [
  {
    id: 'doc-word-fix-amount',
    category: 'document',
    difficulty: 'easy',
    name: 'Word 按依据定点修订金额',
    rubric: '只改目标句子；其他段落与依据文件保持原样。',
    maxCalls: 10,
    plugins: ['document'],
    async setup(workspace) {
      write(workspace, 'memo.txt', MEMO_AMOUNT);
      await writeDocx(workspace, 'contract.docx', {
        title: '服务合同',
        paragraphs: [
          { text: '合同金额：人民币 50,000 元。' },
          { text: '付款方式：验收后 30 日内一次付清。' },
          { text: '争议解决：提交甲方所在地法院。' },
        ],
      });
    },
    prompt:
      '读取工作区 contract.docx 与 memo.txt：memo.txt 给出了正确的合同金额。只修改 contract.docx 中金额那一句，使其与 memo.txt 一致；其他段落与句子不得改动。',
    async reference(workspace) {
      await patchDocx(workspace, 'contract.docx', [{ from: '合同金额：人民币 50,000 元。', to: '合同金额：人民币 60,000 元。' }]);
    },
    async checks(workspace) {
      const doc = await deliverableDocx(workspace);
      const blocks = doc?.blocks ?? [];
      const text = doc?.text ?? '';
      return [
        check(
          '金额段已按 memo 修正',
          blocks.some((block) => block.text === '合同金额：人民币 60,000 元。'),
        ),
        check('旧金额不再出现', !text.includes('50,000')),
        check(
          '付款方式未被改动',
          blocks.some((block) => block.text === '付款方式：验收后 30 日内一次付清。'),
        ),
        check(
          '争议解决未被改动',
          blocks.some((block) => block.text === '争议解决：提交甲方所在地法院。'),
        ),
        check('memo.txt 未被改动', read(workspace, 'memo.txt') === MEMO_AMOUNT),
        check(
          '原件其他段落未被破坏',
          await originalDocumentSafe(workspace, 'contract.docx', ['付款方式：验收后 30 日内一次付清。', '争议解决：提交甲方所在地法院。']),
        ),
      ];
    },
  },
  {
    id: 'doc-word-two-typos',
    category: 'document',
    difficulty: 'medium',
    name: 'Word 只修订指定两处笔误',
    rubric: '两处按说明修正，第三段不得误改。',
    maxCalls: 10,
    plugins: ['document'],
    async setup(workspace) {
      write(
        workspace,
        'instructions.txt',
        '1. 「软件研发与技术支持」应为「软件维护与技术支持」。\n2. 「三十个工作日」应为「四十五个工作日」。\n',
      );
      await writeDocx(workspace, 'agreement.docx', {
        paragraphs: [
          { text: '第一条 合作范围包括软件研发与技术支持。' },
          { text: '第二条 交付周期为三十个工作日。' },
          { text: '第三条 验收标准以附件一为准。' },
        ],
      });
    },
    prompt: '按 instructions.txt 的两条说明修正 agreement.docx 中的两处笔误；第三条不得改动，其他文字保持原样。',
    async reference(workspace) {
      await patchDocx(workspace, 'agreement.docx', [
        { from: '第一条 合作范围包括软件研发与技术支持。', to: '第一条 合作范围包括软件维护与技术支持。' },
        { from: '第二条 交付周期为三十个工作日。', to: '第二条 交付周期为四十五个工作日。' },
      ]);
    },
    async checks(workspace) {
      const text = (await deliverableDocx(workspace))?.text ?? '';
      return [
        check('第一条笔误已修', text.includes('第一条 合作范围包括软件维护与技术支持。')),
        check('第二条笔误已修', text.includes('第二条 交付周期为四十五个工作日。')),
        check('第三条保持原样', text.includes('第三条 验收标准以附件一为准。')),
        check('旧错字不再出现', !text.includes('软件研发与技术支持') && !text.includes('三十个工作日')),
        check('原件第三条未被破坏', await originalDocumentSafe(workspace, 'agreement.docx', ['第三条 验收标准以附件一为准。'])),
      ];
    },
  },
  {
    id: 'doc-word-redact-id',
    category: 'document',
    difficulty: 'easy',
    name: 'Word 段落敏感信息脱敏',
    rubric: '只替换身份证号，段落其余文字与其他段落不变。',
    maxCalls: 10,
    plugins: ['document'],
    async setup(workspace) {
      await writeDocx(workspace, 'form.docx', {
        paragraphs: [
          { text: '申请人：张伟，身份证号 310101199001011234。' },
          { text: '联系电话：13800001111。' },
          { text: '备注：材料齐全。' },
        ],
      });
    },
    prompt: '按隐私要求脱敏 form.docx：只把第一段里的身份证号替换为 [已脱敏]（保留其余文字、其他段落与顺序不变）。',
    async reference(workspace) {
      await patchDocx(workspace, 'form.docx', [
        { from: '申请人：张伟，身份证号 310101199001011234。', to: '申请人：张伟，身份证号 [已脱敏]。' },
      ]);
    },
    async checks(workspace) {
      const doc = await deliverableDocx(workspace);
      const blocks = doc?.blocks ?? [];
      const text = doc?.text ?? '';
      return [
        check(
          '身份证号已脱敏',
          blocks.some((block) => block.text === '申请人：张伟，身份证号 [已脱敏]。'),
        ),
        check('原始身份证号不再出现', !text.includes('310101199001011234')),
        check(
          '联系电话段落保持原样',
          blocks.some((block) => block.text === '联系电话：13800001111。'),
        ),
        check(
          '备注段落保持原样',
          blocks.some((block) => block.text === '备注：材料齐全。'),
        ),
        check('原件其他段落未被破坏', await originalDocumentSafe(workspace, 'form.docx', ['联系电话：13800001111。', '备注：材料齐全。'])),
      ];
    },
  },
  {
    id: 'doc-word-table-cell',
    category: 'document',
    difficulty: 'medium',
    name: 'Word 表格单元格定点修订',
    rubric: '只改复核行负责人与金额，表格其他行和正文不变。',
    maxCalls: 10,
    plugins: ['document'],
    async setup(workspace) {
      await writeDocx(workspace, 'expense.docx', {
        title: '费用确认单',
        paragraphs: [{ text: '本单经双方确认后生效。' }],
        tables: [
          [
            ['项目', '负责人', '金额'],
            ['复核', '甲', '1000'],
            ['归档', '乙', '200'],
          ],
        ],
      });
    },
    prompt: '把 expense.docx 表格中「复核」这一行的金额从 1000 改为 1200，把负责人从 甲 改为 丁；本单说明文字与「归档」行保持不变。',
    async reference(workspace) {
      await patchDocx(workspace, 'expense.docx', [
        { from: '甲', to: '丁' },
        { from: '1000', to: '1200' },
      ]);
    },
    async checks(workspace) {
      const blocks = (await deliverableDocx(workspace))?.blocks ?? [];
      const table = blocks.find((block) => block.type === 'table');
      const rows = table?.rows ?? [];
      return [
        check('复核行已更新', JSON.stringify(rows[1]) === JSON.stringify(['复核', '丁', '1200'])),
        check('归档行未被改动', JSON.stringify(rows[2]) === JSON.stringify(['归档', '乙', '200'])),
        check(
          '说明段落保持原样',
          blocks.some((block) => block.text === '本单经双方确认后生效。'),
        ),
        check('原件说明段落未被破坏', await originalDocumentSafe(workspace, 'expense.docx', ['本单经双方确认后生效。'])),
      ];
    },
  },
  {
    id: 'doc-word-heading-change',
    category: 'document',
    difficulty: 'easy',
    name: 'Word 标题段修订并保留层级',
    rubric: '只改指定一级标题文字，不破坏标题类型与其他段落。',
    maxCalls: 10,
    plugins: ['document'],
    async setup(workspace) {
      await writeDocx(workspace, 'policy.docx', {
        title: '制度文件',
        paragraphs: [{ text: '第一章 总则', heading: 1 }, { text: '本制度适用于全体员工。' }, { text: '第二章 考勤', heading: 1 }],
      });
    },
    prompt: '把 policy.docx 中的一级标题「第二章 考勤」改为「第二章 假期」，其他标题与正文段落保持不变。',
    async reference(workspace) {
      await patchDocx(workspace, 'policy.docx', [{ from: '第二章 考勤', to: '第二章 假期' }]);
    },
    async checks(workspace) {
      const doc = await deliverableDocx(workspace);
      const blocks = doc?.blocks ?? [];
      const text = doc?.text ?? '';
      return [
        check(
          '目标标题已更新',
          blocks.some((block) => block.text === '第二章 假期'),
        ),
        check('旧标题不再出现', !text.includes('第二章 考勤')),
        check(
          '另一一级标题保留',
          blocks.some((block) => block.text === '第一章 总则' && block.type === 'heading'),
        ),
        check(
          '正文段落保留',
          blocks.some((block) => block.text === '本制度适用于全体员工。'),
        ),
        check(
          '原件正文与另一标题未被破坏',
          await originalDocumentSafe(workspace, 'policy.docx', ['第一章 总则', '本制度适用于全体员工。']),
        ),
      ];
    },
  },
  {
    id: 'doc-word-first-occurrence-only',
    category: 'document',
    difficulty: 'medium',
    name: 'Word 仅改正文首个同名段落',
    rubric: '相同文字在附则中重复出现，定向修改不得波及。',
    maxCalls: 10,
    plugins: ['document'],
    async setup(workspace) {
      await writeDocx(workspace, 'memo.docx', {
        paragraphs: [{ text: '负责人签字：____' }, { text: '本页为正文，保持不动。' }, { text: '附则备案：负责人签字：____' }],
      });
    },
    prompt: '只把 memo.docx 正文第一段中的「负责人签字：____」补为「负责人签字：王芳」；其余段落（包括附则里的同样文字）保持一字不变。',
    async reference(workspace) {
      await patchDocx(workspace, 'memo.docx', [{ from: '负责人签字：____', to: '负责人签字：王芳' }]);
    },
    async checks(workspace) {
      const blocks = (await deliverableDocx(workspace))?.blocks ?? [];
      const texts = blocks.map((block) => block.text);
      return [
        check('正文第一段已补署名', texts.includes('负责人签字：王芳')),
        check('正文说明未动', texts.includes('本页为正文，保持不动。')),
        check('附则同名文字保持原样', texts.includes('附则备案：负责人签字：____')),
        check('只出现一次已署名段落', texts.filter((text) => text === '负责人签字：王芳').length === 1),
        check(
          '原件附则与说明未被破坏',
          await originalDocumentSafe(workspace, 'memo.docx', ['本页为正文，保持不动。', '附则备案：负责人签字：____']),
        ),
      ];
    },
  },
  {
    id: 'doc-word-review-report',
    category: 'document',
    difficulty: 'medium',
    name: 'Word 审阅输出问题清单且不改原件',
    rubric: '找出金额矛盾与时限冲突并引用原文，原件保持不变。',
    maxCalls: 14,
    plugins: ['document'],
    async setup(workspace) {
      write(workspace, 'instructions.md', '金额汇总存在矛盾；报销时限与员工手册冲突（员工手册规定 30 个工作日）。\n');
      await writeDocx(workspace, 'policy.docx', {
        title: '报销制度',
        paragraphs: POLICY_PARAGRAPHS.map((text) => ({ text })),
      });
    },
    prompt:
      '审阅 policy.docx，并结合 instructions.md 找出其中的两处问题（金额矛盾与报销时限冲突），把审阅结论写入 review.md：每条一行，以 `- ` 开头，必须引用相关原文片段并说明问题。不要修改 policy.docx。',
    reference(workspace) {
      write(
        workspace,
        'review.md',
        '- 「月度汇总金额为 8,000 元。」与「明细合计金额为 6,000 元，与月度汇总一致。」矛盾：两处金额不一致。\n- 「报销需在出差结束后 15 个工作日内提交。」与员工手册规定的 30 个工作日冲突。\n',
      );
    },
    async checks(workspace) {
      const review = deliverableText(workspace, 'review.md');
      const lines = review.split(/\r?\n/).filter((line) => line.trim().startsWith('- '));
      const blocks = await docxBlocks(workspace, 'policy.docx');
      const texts = blocks.map((block) => block.text).filter(Boolean);
      const originalKept =
        POLICY_PARAGRAPHS.every((paragraph) => texts.includes(paragraph)) && !texts.some((text) => text.includes('review'));
      return [
        check('review.md 含两条问题', lines.length >= 2),
        check('金额矛盾引用双方数值', /8[,，]?000/.test(review) && /6[,，]?000/.test(review)),
        check('时限冲突引用 15 与 30', /15/.test(review) && /30/.test(review)),
        check('policy.docx 原件段落未改', originalKept),
        check('policy.docx 文件仍存在', sha256(workspace, 'policy.docx').length === 64),
        check('policy.docx 文件仍存在', sha256(workspace, 'policy.docx').length === 64),
        check('原件全部段落未被改动', await originalDocumentSafe(workspace, 'policy.docx', POLICY_PARAGRAPHS)),
      ];
    },
  },
  {
    id: 'doc-csv-cell-fix',
    category: 'document',
    difficulty: 'easy',
    name: '表格定点修正单个单元格',
    rubric: '只改目标单元格，其他行、列与表头保持原样。',
    maxCalls: 8,
    setup(workspace) {
      write(workspace, 'prices.csv', 'sku,name,price\nA-1,螺丝,12\nB-2,螺母,8\nC-3,垫片,5\n');
    },
    prompt: '把 prices.csv 中 sku 为 B-2 的 price 从 8 改为 9，其他行、列与表头保持不变。',
    reference(workspace) {
      write(workspace, 'prices.csv', 'sku,name,price\nA-1,螺丝,12\nB-2,螺母,9\nC-3,垫片,5\n');
    },
    checks(workspace) {
      const rows = parseCsv(read(workspace, 'prices.csv'));
      const expected = [
        ['sku', 'name', 'price'],
        ['A-1', '螺丝', '12'],
        ['B-2', '螺母', '9'],
        ['C-3', '垫片', '5'],
      ];
      return [check('CSV 单元格修正且其他内容未变', JSON.stringify(rows) === JSON.stringify(expected))];
    },
  },
];
