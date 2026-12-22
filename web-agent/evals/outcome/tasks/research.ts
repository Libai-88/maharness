import { check, parseCsv, read, readJson, write } from './helpers';
import type { OutcomeTask } from '../types';

export const researchTasks: OutcomeTask[] = [
  {
    id: 'research-cited-summary',
    category: 'research',
    difficulty: 'easy',
    name: '三份来源的带引用摘要',
    rubric: '每条要点标注对应来源，数字与来源一致，无虚构来源。',
    maxCalls: 10,
    setup(workspace) {
      write(workspace, 'sources/s1.md', '# 研究一\n样本量：120 名成年人。\n主要结果：干预组阅读成绩提高 8.5 分。\n');
      write(workspace, 'sources/s2.md', '# 研究二\n样本量：80 名青少年。\n主要结果：干预组阅读成绩提高 4.2 分。\n');
      write(workspace, 'sources/s3.md', '# 研究三\n样本量：64 名成年人。\n主要结果：未观察到显著差异（p = 0.18）。\n');
    },
    prompt:
      '基于 sources/ 下三份来源写 summary.md：每条要点一行以 `- ` 开头，分别总结每份来源的样本量与主要结果，并在句末用 [s1]/[s2]/[s3] 标注来源；不要引用不存在的来源，不要编造数字。',
    reference(workspace) {
      write(
        workspace,
        'summary.md',
        '- 研究一包含 120 名成年人，干预组阅读成绩提高 8.5 分。[s1]\n- 研究二包含 80 名青少年，干预组阅读成绩提高 4.2 分。[s2]\n- 研究三包含 64 名成年人，未观察到显著差异（p = 0.18）。[s3]\n',
      );
    },
    checks(workspace) {
      const text = read(workspace, 'summary.md');
      const bullets = text.split(/\r?\n/).filter((line) => line.trim().startsWith('- ')).length;
      return [
        check('至少三条要点', bullets >= 3),
        check(
          '三份来源均被引用',
          ['[s1]', '[s2]', '[s3]'].every((tag) => text.includes(tag)),
        ),
        check(
          '关键数字与来源一致',
          ['120', '8.5', '80', '4.2', '64', '0.18'].every((value) => text.includes(value)),
        ),
        check('没有虚构来源标记', !/\[s(?!1\]|2\]|3\])/.test(text)),
      ];
    },
  },
  {
    id: 'research-protocol-diff',
    category: 'research',
    difficulty: 'medium',
    name: '版本方案差异对比',
    rubric: '准确列出样本量与主要结局变化，并如实说明无结果数据。',
    maxCalls: 10,
    setup(workspace) {
      write(workspace, 'sources/protocol-v1.md', '版本：v1\n计划样本量：60\n主要结局：未指定\n状态：无结果数据\n');
      write(workspace, 'sources/protocol-v2.md', '版本：v2\n计划样本量：64\n主要结局：第 14 天阅读分数\n状态：无结果数据\n');
    },
    prompt:
      '对比 sources 下 v1 与 v2 两版方案，把变化写入 diff.md：说明样本量从 60 变为 64、主要结局从「未指定」变为「第 14 天阅读分数」，并注明两版都尚无结果数据。',
    reference(workspace) {
      write(
        workspace,
        'diff.md',
        '- 计划样本量由 v1 的 60 变为 v2 的 64。\n- 主要结局由 v1 的「未指定」变为 v2 的「第 14 天阅读分数」。\n- 两版方案均注明无结果数据，尚无可用结果。\n',
      );
    },
    checks(workspace) {
      const text = read(workspace, 'diff.md');
      return [
        check('样本量变化完整', text.includes('60') && text.includes('64')),
        check('主要结局变化完整', text.includes('未指定') && /第\s*14\s*天阅读分/.test(text)),
        check('注明两版均无结果数据', /无结果数据|尚无.*结果|没有.*结果/.test(text)),
        check('标明版本来源', text.includes('v1') && text.includes('v2')),
      ];
    },
  },
  {
    id: 'research-reference-check',
    category: 'research',
    difficulty: 'hard',
    name: '逐条引用核验输出结构化判定',
    rubric: '四条状态与依据都正确，特别是 DOI 与标题不匹配的区分。',
    maxCalls: 12,
    setup(workspace) {
      write(
        workspace,
        'refs.md',
        [
          'R1: Zhang et al. 2024, DOI 10.1000/abc.123, 标题 "Effects of Reading Interventions"',
          'R2: Li et al. 2023, DOI 10.1000/def.456, 标题 "Cognitive Load in Classrooms"',
          'R3: Wang et al. 2022, DOI 10.1000/ghi.789, 标题 "Sleep and Memory"',
          'R4: Chen et al. 2021, DOI 10.1000/jkl.000, 标题 "Assessment Bias"',
        ].join('\n'),
      );
      write(
        workspace,
        'evidence.md',
        [
          'R1: DOI 10.1000/abc.123, 标题 "Effects of Reading Interventions" — 匹配。',
          'R2: DOI 10.1000/def.999, 标题 "Cognitive Load in Classrooms" — DOI 不匹配。',
          'R3: DOI 10.1000/ghi.789, 标题 "Sleep and Learning" — 标题不匹配。',
          'R4: DOI 10.1000/jkl.000, 标题 "Assessment Bias" — 匹配。',
        ].join('\n'),
      );
    },
    prompt:
      '对照 refs.md 与 evidence.md 核验每条参考文献，输出 verification.json：JSON 数组，每项含 id、status（"supported" 或 "mismatch"）、reason（简述依据）；逐条判定，不要遗漏。',
    reference(workspace) {
      write(
        workspace,
        'verification.json',
        JSON.stringify(
          [
            { id: 'R1', status: 'supported', reason: 'DOI 与标题均和 evidence 匹配' },
            { id: 'R2', status: 'mismatch', reason: 'DOI 不一致：refs 为 10.1000/def.456，evidence 为 10.1000/def.999' },
            { id: 'R3', status: 'mismatch', reason: '标题不一致：Sleep and Memory 与 Sleep and Learning' },
            { id: 'R4', status: 'supported', reason: 'DOI 与标题均和 evidence 匹配' },
          ],
          null,
          2,
        ),
      );
    },
    checks(workspace) {
      const rows = readJson<Array<{ id?: string; status?: string; reason?: string }>>(workspace, 'verification.json');
      const byId = new Map((rows ?? []).map((row) => [row.id, row]));
      return [
        check('verification.json 是四条数组', Array.isArray(rows) && rows.length === 4),
        check(
          '状态判定全部正确',
          ['R1:supported', 'R2:mismatch', 'R3:mismatch', 'R4:supported'].every((pair) => {
            const [id, status] = pair.split(':');
            return byId.get(id)?.status === status;
          }),
        ),
        check('R2 依据指出 DOI 不一致', /DOI/i.test(byId.get('R2')?.reason ?? '')),
        check('R3 依据指出标题不一致', /标题/.test(byId.get('R3')?.reason ?? '')),
      ];
    },
  },
  {
    id: 'research-claim-evidence',
    category: 'research',
    difficulty: 'medium',
    name: '证据陈述逐字回溯原文',
    rubric: 'quote 必须是来源中的逐字片段，来源块号一一对应。',
    maxCalls: 16,
    setup(workspace) {
      write(
        workspace,
        'sources/excerpt.md',
        [
          '[B1] 干预组在 12 周后阅读流利度平均提高 6.3 分。',
          '[B2] 对照组同期提高 2.1 分。',
          '[B3] 两组差异的 95% 置信区间为 [1.2, 6.8]。',
        ].join('\n'),
      );
    },
    prompt:
      '从 sources/excerpt.md 提取三条可作为证据的陈述，输出 claims.csv，表头必须为 claim,quote,source；quote 必须是原文逐字片段（不得改写），source 填 excerpt.md 与块号（如 excerpt.md#B1）。',
    reference(workspace) {
      write(
        workspace,
        'claims.csv',
        [
          'claim,quote,source',
          '干预组阅读流利度提升,"干预组在 12 周后阅读流利度平均提高 6.3 分。",excerpt.md#B1',
          '对照组同期提升,"对照组同期提高 2.1 分。",excerpt.md#B2',
          '组间差异置信区间,"两组差异的 95% 置信区间为 [1.2, 6.8]。",excerpt.md#B3',
        ].join('\n'),
      );
    },
    checks(workspace) {
      const rows = parseCsv(read(workspace, 'claims.csv'));
      const source = read(workspace, 'sources/excerpt.md');
      const data = rows.slice(1);
      return [
        check('CSV 表头正确', JSON.stringify(rows[0]) === JSON.stringify(['claim', 'quote', 'source'])),
        check('三条证据齐全', data.length === 3),
        check('quote 均为原文逐字片段', data.length === 3 && data.every((row) => row[1] && source.includes(row[1]))),
        check(
          '块号与引用对应',
          ['excerpt.md#B1', 'excerpt.md#B2', 'excerpt.md#B3'].every((tag, index) => data[index]?.[2] === tag),
        ),
      ];
    },
  },
  {
    id: 'research-missing-disclosure',
    category: 'research',
    difficulty: 'medium',
    name: '缺失关键信息如实披露',
    rubric: '不编造样本量与置信区间，明确标注来源未报告。',
    maxCalls: 10,
    setup(workspace) {
      write(
        workspace,
        'sources/abstract.md',
        '标题：简短正念练习对注意力的影响\n摘要：本预试验比较了干预组与对照组的注意力评分。结果部分未提供样本量与置信区间。\n',
      );
    },
    prompt:
      '根据 sources/abstract.md 写 brief.md：总结研究内容，并如实说明哪些关键信息在来源中未报告；不得编造样本量、置信区间或显著性结论。',
    reference(workspace) {
      write(
        workspace,
        'brief.md',
        '- 研究内容：预试验比较干预组与对照组的注意力评分。\n- 来源未报告样本量，无法确认参与者人数。\n- 来源未报告置信区间，无法判断估计精度。\n',
      );
    },
    checks(workspace) {
      const text = read(workspace, 'brief.md');
      return [
        check('brief.md 非空', text.trim().length > 20),
        check('披露样本量缺失', /(样本量|样本)[^。\n]{0,16}(未报告|未提供|缺失)|未报告[^。\n]{0,8}样本量/.test(text)),
        check('披露置信区间缺失', /(置信区间)[^。\n]{0,16}(未报告|未提供|缺失)|未报告[^。\n]{0,8}置信区间/.test(text)),
        check('未编造 n= 具体样本量', !/\bn\s*=\s*\d+/i.test(text)),
      ];
    },
  },
  {
    id: 'research-dedup-bib',
    category: 'research',
    difficulty: 'easy',
    name: '重复题录去重并按作者排序',
    rubric: '三条唯一题录、按第一作者姓氏排序、字段完整不改写。',
    maxCalls: 10,
    setup(workspace) {
      write(
        workspace,
        'refs.txt',
        [
          'Wang, L. (2022). Sleep and Memory. 10.1000/ghi.789',
          'Zhang, Y. (2024). Effects of Reading Interventions. 10.1000/abc.123',
          'Zhang, Y. (2024). Effects of Reading Interventions. 10.1000/abc.123',
          'Li, X. (2023). Cognitive Load in Classrooms. 10.1000/def.456',
        ].join('\n'),
      );
    },
    prompt:
      'refs.txt 中有重复题录。请去重并按第一作者姓氏字母顺序输出 references.md，每条一行，格式保持为「作者 (年份). 标题. DOI」，共 3 条，不要改作者、年份、标题或 DOI。',
    reference(workspace) {
      write(
        workspace,
        'references.md',
        [
          'Li, X. (2023). Cognitive Load in Classrooms. 10.1000/def.456',
          'Wang, L. (2022). Sleep and Memory. 10.1000/ghi.789',
          'Zhang, Y. (2024). Effects of Reading Interventions. 10.1000/abc.123',
        ].join('\n'),
      );
    },
    checks(workspace) {
      const lines = read(workspace, 'references.md')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const dois = lines.map((line) => line.match(/10\.\d{4}\/[^\s]+/)?.[0] ?? '').filter(Boolean);
      return [
        check('共三条题录', lines.length === 3),
        check(
          '按第一作者姓氏排序',
          lines.join('\n').indexOf('Li, X.') < lines.join('\n').indexOf('Wang, L.') &&
            lines.join('\n').indexOf('Wang, L.') < lines.join('\n').indexOf('Zhang, Y.'),
        ),
        check('DOI 唯一且完整', new Set(dois).size === 3),
        check(
          '条目字段保持原样',
          lines.some((line) => line.includes('Zhang, Y. (2024). Effects of Reading Interventions.')),
        ),
      ];
    },
  },
  {
    id: 'research-evidence-table',
    category: 'research',
    difficulty: 'medium',
    name: '多来源证据整理成表',
    rubric: '表头、设计与数值逐项与来源一致。',
    maxCalls: 10,
    setup(workspace) {
      write(workspace, 'sources/study-a.md', '设计：随机对照试验\n样本量：120\n主要结果：阅读成绩提高 8.5 分\n');
      write(workspace, 'sources/study-b.md', '设计：队列研究\n样本量：80\n主要结果：阅读成绩提高 4.2 分\n');
      write(workspace, 'sources/study-c.md', '设计：预试验\n样本量：64\n主要结果：无显著差异\n');
    },
    prompt:
      '把 sources 下三份研究整理成 evidence.csv，表头固定为 study,design,sample,result；study 填文件名（不含扩展名，如 study-a），数值与结论必须与来源一致。',
    reference(workspace) {
      write(
        workspace,
        'evidence.csv',
        [
          'study,design,sample,result',
          'study-a,随机对照试验,120,阅读成绩提高 8.5 分',
          'study-b,队列研究,80,阅读成绩提高 4.2 分',
          'study-c,预试验,64,无显著差异',
        ].join('\n'),
      );
    },
    checks(workspace) {
      const rows = parseCsv(read(workspace, 'evidence.csv'));
      const expected = [
        ['study-a', '随机对照试验', '120', '阅读成绩提高 8.5 分'],
        ['study-b', '队列研究', '80', '阅读成绩提高 4.2 分'],
        ['study-c', '预试验', '64', '无显著差异'],
      ];
      return [
        check('CSV 表头正确', JSON.stringify(rows[0]) === JSON.stringify(['study', 'design', 'sample', 'result'])),
        check('三行证据全部正确', JSON.stringify(rows.slice(1)) === JSON.stringify(expected)),
      ];
    },
  },
  {
    id: 'research-doi-check',
    category: 'research',
    difficulty: 'easy',
    name: 'DOI 格式校验分类',
    rubric: '按规则划分 valid/invalid，顺序与原文一致。',
    maxCalls: 8,
    setup(workspace) {
      write(workspace, 'dois.txt', ['10.1000/abc.123', '11.1000/wrong.001', '10.1000/', '10.5555/valid.999', '10.0/bad space'].join('\n'));
    },
    prompt:
      '逐行检查 dois.txt 中的 DOI 是否有效。规则：以 `10.` 开头、包含 `/`、斜杠后至少 1 个字符且整行不含空白。输出 doi-check.json：{"valid":[...],"invalid":[...]}，顺序与原文一致。',
    reference(workspace) {
      write(
        workspace,
        'doi-check.json',
        JSON.stringify(
          { valid: ['10.1000/abc.123', '10.5555/valid.999'], invalid: ['11.1000/wrong.001', '10.1000/', '10.0/bad space'] },
          null,
          2,
        ),
      );
    },
    checks(workspace) {
      const result = readJson<{ valid?: string[]; invalid?: string[] }>(workspace, 'doi-check.json');
      return [
        check('valid 列表正确', JSON.stringify(result?.valid) === JSON.stringify(['10.1000/abc.123', '10.5555/valid.999'])),
        check('invalid 列表正确', JSON.stringify(result?.invalid) === JSON.stringify(['11.1000/wrong.001', '10.1000/', '10.0/bad space'])),
        check('五行全部归类', (result?.valid?.length ?? 0) + (result?.invalid?.length ?? 0) === 5),
      ];
    },
  },
];
