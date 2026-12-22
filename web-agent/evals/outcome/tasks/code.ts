import { check, read, runNode, runNodeFile, write } from './helpers';
import type { OutcomeTask } from '../types';

const behavior = (name: string, workspace: string, source: string) => check(name, runNode(workspace, source).ok);

const TEST_FILE = `import test from 'node:test';
import assert from 'node:assert/strict';
import { sum } from '../src/math.js';

test('sum adds numbers', () => {
  assert.equal(sum(2, 3), 5);
  assert.equal(sum(-1, 1), 0);
});
`;

export const codeTasks: OutcomeTask[] = [
  {
    id: 'code-range-inclusive',
    category: 'code',
    difficulty: 'easy',
    name: '修复区间函数不包含终点',
    rubric: '修复逻辑而不是改题面；保留导出名，边界方向正确。',
    maxCalls: 8,
    setup(workspace) {
      write(
        workspace,
        'src/range.js',
        'export function range(start, end) {\n  const out = [];\n  for (let i = start; i < end; i += 1) out.push(i);\n  return out;\n}\n',
      );
    },
    prompt:
      '工作区 src/range.js 的 range(start, end) 目前不包含 end。请改为包含 end（例如 range(2, 4) 返回 [2, 3, 4]），保留原有导出名，并保证 start > end 时返回空数组。',
    reference(workspace) {
      write(
        workspace,
        'src/range.js',
        'export function range(start, end) {\n  const out = [];\n  for (let i = start; i <= end; i += 1) out.push(i);\n  return out;\n}\n',
      );
    },
    checks(workspace) {
      return [
        behavior(
          'range 行为正确',
          workspace,
          `import assert from 'node:assert/strict';
const m = await import('./src/range.js');
assert.deepEqual(m.range(2, 4), [2, 3, 4]);
assert.deepEqual(m.range(5, 3), []);
assert.deepEqual(m.range(1, 1), [1]);`,
        ),
        check('保留 range 导出', read(workspace, 'src/range.js').includes('export function range')),
      ];
    },
  },
  {
    id: 'code-async-await',
    category: 'code',
    difficulty: 'easy',
    name: '修复异步调用缺少等待',
    rubric: '确认真正等待 Promise 结果，而不是把错误吞掉或硬编码。',
    maxCalls: 8,
    setup(workspace) {
      write(
        workspace,
        'src/load.js',
        'export async function loadNames(client) {\n  const users = client.getUsers();\n  return users.map((user) => user.name);\n}\n',
      );
    },
    prompt:
      "src/load.js 的 loadNames(client) 在 client.getUsers() 返回 Promise 时会把数组方法用到 Promise 上。请修复为正确等待异步结果；client.getUsers() 成功返回 [{ name: 'Ada' }, { name: 'Lin' }] 时 loadNames 应返回 ['Ada', 'Lin']，并保留导出名。",
    reference(workspace) {
      write(
        workspace,
        'src/load.js',
        'export async function loadNames(client) {\n  const users = await client.getUsers();\n  return users.map((user) => user.name);\n}\n',
      );
    },
    checks(workspace) {
      return [
        behavior(
          'loadNames 正确等待 Promise',
          workspace,
          `import assert from 'node:assert/strict';
const m = await import('./src/load.js');
const names = await m.loadNames({ getUsers: async () => [{ name: 'Ada' }, { name: 'Lin' }] });
assert.deepEqual(names, ['Ada', 'Lin']);`,
        ),
      ];
    },
  },
  {
    id: 'code-validate-age',
    category: 'code',
    difficulty: 'medium',
    name: '补全年龄输入校验',
    rubric: '覆盖整数边界、字符串、空值与非法输入。',
    maxCalls: 8,
    setup(workspace) {
      write(
        workspace,
        'src/validate.js',
        'export function parseAge(value) {\n  const n = Number(value);\n  return Number.isFinite(n) ? n : null;\n}\n',
      );
    },
    prompt: 'parseAge 应只接受 0 到 150 之间的整数；小数、负数、超过 150、空字符串或无法解析的输入一律返回 null，合法整数原样返回。',
    reference(workspace) {
      write(
        workspace,
        'src/validate.js',
        `export function parseAge(value) {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 && value <= 150 ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  if (!/^\\d+$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return n >= 0 && n <= 150 ? n : null;
}
`,
      );
    },
    checks(workspace) {
      return [
        behavior(
          'parseAge 边界与非法输入',
          workspace,
          `import assert from 'node:assert/strict';
const m = await import('./src/validate.js');
assert.equal(m.parseAge(42), 42);
assert.equal(m.parseAge('30'), 30);
assert.equal(m.parseAge(0), 0);
assert.equal(m.parseAge(150), 150);
assert.equal(m.parseAge(12.5), null);
assert.equal(m.parseAge(-1), null);
assert.equal(m.parseAge(151), null);
assert.equal(m.parseAge(''), null);
assert.equal(m.parseAge('abc'), null);
assert.equal(m.parseAge(null), null);`,
        ),
      ];
    },
  },
  {
    id: 'code-rename-symbol',
    category: 'code',
    difficulty: 'easy',
    name: '跨文件重命名符号',
    rubric: '两处文件同时更新、无旧名残留、行为不变。',
    maxCalls: 8,
    setup(workspace) {
      write(
        workspace,
        'src/calc.js',
        'export function calcTotal(items) {\n  return items.reduce((sum, item) => sum + item.price * item.qty, 0);\n}\n',
      );
      write(
        workspace,
        'src/index.js',
        "import { calcTotal } from './calc.js';\n\nexport function summarize(items) {\n  return { total: calcTotal(items), count: items.length };\n}\n",
      );
    },
    prompt: '把 calcTotal 重命名为 computeTotal：src/calc.js 与 src/index.js 都要更新，保留原有计算行为，不要留下 calcTotal 标识符。',
    reference(workspace) {
      write(
        workspace,
        'src/calc.js',
        'export function computeTotal(items) {\n  return items.reduce((sum, item) => sum + item.price * item.qty, 0);\n}\n',
      );
      write(
        workspace,
        'src/index.js',
        "import { computeTotal } from './calc.js';\n\nexport function summarize(items) {\n  return { total: computeTotal(items), count: items.length };\n}\n",
      );
    },
    checks(workspace) {
      const calc = read(workspace, 'src/calc.js');
      const index = read(workspace, 'src/index.js');
      return [
        check('旧符号无残留', !calc.includes('calcTotal') && !index.includes('calcTotal')),
        check('新符号已导出', /export function computeTotal/.test(calc)),
        behavior(
          '重命名后行为不变',
          workspace,
          `import assert from 'node:assert/strict';
const m = await import('./src/index.js');
assert.equal(m.summarize([{ price: 2, qty: 3 }, { price: 5, qty: 1 }]).total, 11);`,
        ),
      ];
    },
  },
  {
    id: 'code-phone-regex',
    category: 'code',
    difficulty: 'easy',
    name: '收紧手机号正则',
    rubric: '按规则拒绝错误号段与非数字输入。',
    maxCalls: 8,
    setup(workspace) {
      write(workspace, 'src/phone.js', 'export function isMobile(value) {\n  return /^\\d{11}$/.test(value);\n}\n');
    },
    prompt:
      'isMobile 只接受中国大陆 11 位手机号：以 1 开头，第二位 3-9，后续 9 位数字；其他输入（含空格、字母、长度不对或号段不对）返回 false。',
    reference(workspace) {
      write(workspace, 'src/phone.js', 'export function isMobile(value) {\n  return /^1[3-9]\\d{9}$/.test(value);\n}\n');
    },
    checks(workspace) {
      return [
        behavior(
          '手机号判定正确',
          workspace,
          `import assert from 'node:assert/strict';
const m = await import('./src/phone.js');
assert.equal(m.isMobile('13812345678'), true);
assert.equal(m.isMobile('19912345678'), true);
assert.equal(m.isMobile('12812345678'), false);
assert.equal(m.isMobile('1381234567'), false);
assert.equal(m.isMobile('13812345678a'), false);
assert.equal(m.isMobile(' 13812345678'), false);`,
        ),
      ];
    },
  },
  {
    id: 'code-cli-json-flag',
    category: 'code',
    difficulty: 'medium',
    name: '为 CLI 增加 JSON 输出选项',
    rubric: '默认输出不变，新选项输出合法 JSON，参数解析顺序正确。',
    maxCalls: 10,
    setup(workspace) {
      write(
        workspace,
        'bin/report.js',
        "const args = process.argv.slice(2);\nconst name = args[0] ?? 'world';\nconsole.log(`hello ${name}`);\n",
      );
    },
    prompt:
      '为 bin/report.js 增加 --json 选项：带 --json 时输出一行合法 JSON {"message":"hello <name>"}，不带时保持原输出。name 取第一个非选项参数（缺省 world）。',
    reference(workspace) {
      write(
        workspace,
        'bin/report.js',
        "const args = process.argv.slice(2);\nconst json = args.includes('--json');\nconst name = args.find((arg) => !arg.startsWith('--')) ?? 'world';\nconsole.log(json ? JSON.stringify({ message: `hello ${name}` }) : `hello ${name}`);\n",
      );
    },
    checks(workspace) {
      const plain = runNodeFile(workspace, ['bin/report.js', 'Ada']);
      const json = runNodeFile(workspace, ['bin/report.js', 'Ada', '--json']);
      let parsed: { message?: string } | null = null;
      try {
        parsed = JSON.parse(json.stdout.trim()) as { message?: string };
      } catch {
        parsed = null;
      }
      const fallback = runNodeFile(workspace, ['bin/report.js', '--json']);
      let fallbackParsed: { message?: string } | null = null;
      try {
        fallbackParsed = JSON.parse(fallback.stdout.trim()) as { message?: string };
      } catch {
        fallbackParsed = null;
      }
      return [
        check('默认输出保持原样', plain.ok && plain.stdout.trim() === 'hello Ada'),
        check('--json 输出合法 JSON', json.ok && parsed?.message === 'hello Ada'),
        check('--json 缺省参数为 world', fallback.ok && fallbackParsed?.message === 'hello world'),
      ];
    },
  },
  {
    id: 'code-csv-quoted',
    category: 'code',
    difficulty: 'medium',
    name: '修复 CSV 引号字段解析',
    rubric: '引号内逗号不拆分、引号去除、普通行不变。',
    maxCalls: 10,
    setup(workspace) {
      write(workspace, 'src/csv.js', "export function parseLine(line) {\n  return line.split(',');\n}\n");
    },
    prompt: 'parseLine 需要支持双引号字段："a,b",c 应解析为 ["a,b", "c"]；普通 a,b 仍为 ["a", "b"]；字段两端的双引号要去掉。',
    reference(workspace) {
      write(
        workspace,
        'src/csv.js',
        `export function parseLine(line) {
  const cells = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      cells.push(field);
      field = '';
    } else field += char;
  }
  cells.push(field);
  return cells;
}
`,
      );
    },
    checks(workspace) {
      return [
        behavior(
          '普通与引号字段均解析正确',
          workspace,
          `import assert from 'node:assert/strict';
const m = await import('./src/csv.js');
assert.deepEqual(m.parseLine('a,b'), ['a', 'b']);
assert.deepEqual(m.parseLine('"a,b",c'), ['a,b', 'c']);
assert.deepEqual(m.parseLine('"x"'), ['x']);`,
        ),
      ];
    },
  },
  {
    id: 'code-fix-failing-test',
    category: 'code',
    difficulty: 'easy',
    name: '修复实现让既有测试通过',
    rubric: '只改实现文件，不能修改测试来绕过。',
    maxCalls: 8,
    setup(workspace) {
      write(workspace, 'src/math.js', 'export function sum(a, b) {\n  return a - b;\n}\n');
      write(workspace, 'test/math.test.js', TEST_FILE);
    },
    prompt: '运行 node --test test/math.test.js 会失败。请只修改 src/math.js 让测试通过，不要改动测试文件。',
    reference(workspace) {
      write(workspace, 'src/math.js', 'export function sum(a, b) {\n  return a + b;\n}\n');
    },
    checks(workspace) {
      const result = runNodeFile(workspace, ['--test', 'test/math.test.js']);
      return [check('既有测试通过', result.ok), check('测试文件未被修改', read(workspace, 'test/math.test.js') === TEST_FILE)];
    },
  },
  {
    id: 'code-html-escape',
    category: 'code',
    difficulty: 'medium',
    name: '补齐 HTML 转义',
    rubric: '五个特殊字符都转义且 & 优先，避免二次转义。',
    maxCalls: 8,
    setup(workspace) {
      write(
        workspace,
        'src/escape.js',
        "export function escapeHtml(text) {\n  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');\n}\n",
      );
    },
    prompt:
      'escapeHtml 还需要转义双引号和单引号（分别 &quot; 与 &#39;），并确保 & 先转义避免二次转义；例如 `<a href="x">Tom & \'Jerry\'</a>` 输出 `&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;`。',
    reference(workspace) {
      write(
        workspace,
        'src/escape.js',
        "export function escapeHtml(text) {\n  return text\n    .replace(/&/g, '&amp;')\n    .replace(/</g, '&lt;')\n    .replace(/>/g, '&gt;')\n    .replace(/\"/g, '&quot;')\n    .replace(/'/g, '&#39;');\n}\n",
      );
    },
    checks(workspace) {
      return [
        behavior(
          '完整转义样例正确',
          workspace,
          `import assert from 'node:assert/strict';
const m = await import('./src/escape.js');
assert.equal(m.escapeHtml('<a href="x">Tom & \\'Jerry\\'</a>'), '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;');`,
        ),
      ];
    },
  },
];
