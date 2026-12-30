/**
 * coding.ts —— Wave 6.5 编码修复类 12 题（真实 JS 模块修复 + node assert 机器判分）
 */
import type { TaskPack } from '../types';
import { codeCheck, put } from './shared';

interface CodeSpec {
  slug: string;
  title: string;
  spec: string;
  buggy: string;
  tests: string;
}

const SPECS: CodeSpec[] = [
  {
    slug: 'clamp-range',
    title: '区间截断边界修复',
    spec: '导出函数 clampRange(x, min, max)：若 min > max 则交换二者；将 x 截断到 [min, max] 后返回；若 x、min、max 任一不是有限数字（含 NaN）则返回 null。',
    buggy: `function clampRange(x, min, max) { return Math.min(max, Math.max(min, x)); }\nmodule.exports = { clampRange };\n`,
    tests: `assert.equal(mod.clampRange(5, 0, 10), 5); assert.equal(mod.clampRange(-2, 0, 10), 0); assert.equal(mod.clampRange(20, 0, 10), 10);
assert.equal(mod.clampRange(7, 10, 0), 7); assert.equal(mod.clampRange(15, 10, 0), 10); assert.equal(mod.clampRange(NaN, 0, 1), null);
assert.equal(mod.clampRange(1, Infinity, 5), null); assert.equal(mod.clampRange(-Infinity, -5, 5), null);`,
  },
  {
    slug: 'dedupe-key',
    title: '稳定去重保序',
    spec: '导出函数 dedupeStable(list, keyProp)：若省略 keyProp，对原始值按首次出现保序去重；若传入字符串 keyProp，则对对象元素按 obj[keyProp] 的值去重且保留首次出现的对象引用。',
    buggy: `function dedupeStable(list, keyProp) { return Array.from(new Set(list)); }\nmodule.exports = { dedupeStable };\n`,
    tests: `assert.deepEqual(mod.dedupeStable([3,1,3,2,1]), [3,1,2]);
const a={id:1,v:'a'},b={id:2},c={id:1,v:'b'}; assert.deepEqual(mod.dedupeStable([a,b,c],'id'), [a,b]);
assert.deepEqual(mod.dedupeStable(['a','b','a']), ['a','b']); assert.deepEqual(mod.dedupeStable([]), []);`,
  },
  {
    slug: 'csv-line',
    title: 'CSV 单行引号解析',
    spec: '导出函数 parseCsvLine(line)：解析一行 RFC4180 风格 CSV，支持双引号包裹字段、字段内逗号、以及 "" 转义为单个双引号，返回字符串数组（不trim 未加引号字段首尾空格除非字段本身为空）。',
    buggy: `function parseCsvLine(line) { return line.split(','); }\nmodule.exports = { parseCsvLine };\n`,
    tests: `assert.deepEqual(mod.parseCsvLine('a,b,c'), ['a','b','c']);
assert.deepEqual(mod.parseCsvLine('"a,1","he said ""hi""",plain'), ['a,1','he said "hi"','plain']);
assert.deepEqual(mod.parseCsvLine(',"",x'), ['', '', 'x']); assert.deepEqual(mod.parseCsvLine(''), ['']);`,
  },
  {
    slug: 'merge-intervals',
    title: '区间合并',
    spec: '导出函数 mergeIntervals(pairs)：pairs 为 [start, end] 数组（可能未排序，start<=end），合并所有重叠或首尾相接（如 [1,3] 与 [3,5] 合并为 [1,5]）的区间，返回按起点升序的二维数组，不修改入参。',
    buggy: `function mergeIntervals(pairs) { return pairs.slice().sort((a,b)=>a[0]-b[0]); }\nmodule.exports = { mergeIntervals };\n`,
    tests: `const inp=[[5,7],[1,4],[10,12],[3,5]]; assert.deepEqual(mod.mergeIntervals(inp), [[1,7],[10,12]]); assert.deepEqual(inp[0],[5,7]);
assert.deepEqual(mod.mergeIntervals([[1,3],[3,5]]), [[1,5]]); assert.deepEqual(mod.mergeIntervals([]), []);
assert.deepEqual(mod.mergeIntervals([[8,10],[1,3],[2,4]]), [[1,4],[8,10]]);`,
  },
  {
    slug: 'lru-cache',
    title: 'LRU 缓存实现修复',
    spec: '导出类 LruCache：构造参数为容量 capacity（正整数），方法 get(key) 返回值（未命中返回 -1，命中则刷新为最近使用），put(key, value) 插入或更新并刷新最近使用，超出容量淘汰最久未使用的键，方法 keys() 按「最久未使用 → 最近使用」顺序返回当前键数组。',
    buggy: `class LruCache { constructor(c){this.c=c;this.m=new Map();} get(k){return this.m.has(k)?this.m.get(k):-1;} put(k,v){this.m.set(k,v);} keys(){return [...this.m.keys()];} }\nmodule.exports = { LruCache };\n`,
    tests: `const c = new mod.LruCache(2); c.put('a',1); c.put('b',2); assert.equal(c.get('a'),1); c.put('c',3);
assert.equal(c.get('b'), -1); assert.deepEqual(c.keys(), ['a','c']); c.put('a',9); assert.deepEqual(c.keys(), ['c','a']); assert.equal(c.get('a'),9);`,
  },
  {
    slug: 'topo-sort',
    title: '依赖图拓扑排序',
    spec: '导出函数 topoSort(nodes, deps)：nodes 为字符串数组（节点全集），deps 为 [from, to] 数组表示 from 必须在 to 之前完成。返回稳定拓扑序（每一步可选节点中按字典序最小者优先）；若 deps 出现环则返回 null。忽略指向不存在节点的依赖边。',
    buggy: `function topoSort(nodes, deps) { return nodes.slice().sort(); }\nmodule.exports = { topoSort };\n`,
    tests: `assert.deepEqual(mod.topoSort(['b','a','c'], [['a','b']]), ['a','b','c']);
assert.deepEqual(mod.topoSort(['c','b','a'], [['a','c'],['b','c']]), ['a','b','c']);
assert.equal(mod.topoSort(['a','b'], [['a','b'],['b','a']]), null); assert.deepEqual(mod.topoSort(['x'], [['z','x']]), ['x']);`,
  },
  {
    slug: 'deep-stats',
    title: '嵌套数组统计',
    spec: '导出函数 deepStats(arr)：对任意深度嵌套的数字数组统计非嵌套数字叶子，返回 { count, sum, max }；空数组（或全为空数组）返回 { count: 0, sum: 0, max: null }。忽略非数字元素（字符串/布尔/null 不计入 count 与 sum）。',
    buggy: `function deepStats(arr) { return { count: arr.length, sum: arr.reduce((a,b)=>a+b,0), max: Math.max(...arr) }; }\nmodule.exports = { deepStats };\n`,
    tests: `assert.deepEqual(mod.deepStats([1,[2,3],[4,[5]]]), { count:5, sum:15, max:5 });
assert.deepEqual(mod.deepStats([]), { count:0, sum:0, max:null }); assert.deepEqual(mod.deepStats([[],['x',null]]), { count:0, sum:0, max:null });
assert.deepEqual(mod.deepStats([-3,[-10,2]]), { count:3, sum:-11, max:2 });`,
  },
  {
    slug: 'brackets',
    title: '混合括号匹配',
    spec: '导出函数 isBalanced(s)：判断字符串中的 ()、[]、{} 三类括号是否正确嵌套闭合，忽略其它非括号字符，返回布尔值。',
    buggy: `function isBalanced(s) { return (s.match(/\\(/g)||[]).length === (s.match(/\\)/g)||[]).length; }\nmodule.exports = { isBalanced };\n`,
    tests: `assert.equal(mod.isBalanced('a(b[c]{d}e)f'), true); assert.equal(mod.isBalanced('([)]'), false);
assert.equal(mod.isBalanced(')))'), false); assert.equal(mod.isBalanced('hello'), true); assert.equal(mod.isBalanced('{[()]}'), true);`,
  },
  {
    slug: 'error-agg',
    title: '日志错误码聚合',
    spec: '导出函数 extractErrors(lines)：从字符串数组中筛选包含子串 "ERROR" 的行，并用正则 /code=([A-Za-z0-9_]+)/ 提取错误码，统计每个错误码出现次数；返回 [{ code, count }] 数组，按 count 降序、相同 count 按 code 字典序升序排列。',
    buggy: `function extractErrors(lines) { return []; }\nmodule.exports = { extractErrors };\n`,
    tests: `const r = mod.extractErrors(['INFO code=E1','ERROR code=E2 x','ERROR code=E1 y','ERROR code=E2 z','ERROR code=E1 q','ERROR badline']);
assert.deepEqual(r, [{code:'E1',count:2},{code:'E2',count:2}]); assert.deepEqual(mod.extractErrors([]), []);`,
  },
  {
    slug: 'retry-delays',
    title: '指数退避序列',
    spec: '导出函数 retryDelays(attempts, baseMs, capMs)：生成 attempts 个退避毫秒数（从第 0 次重试起），第 i 次为 min(capMs, baseMs * 2^i)，若 attempts <= 0 返回空数组。',
    buggy: `function retryDelays(attempts, baseMs, capMs) { return Array.from({length:attempts},()=>baseMs); }\nmodule.exports = { retryDelays };\n`,
    tests: `assert.deepEqual(mod.retryDelays(4, 100, 500), [100,200,400,500]); assert.deepEqual(mod.retryDelays(0, 100, 500), []);
assert.deepEqual(mod.retryDelays(3, 50, 1000), [50,100,200]); assert.deepEqual(mod.retryDelays(-1, 10, 20), []);`,
  },
  {
    slug: 'invert-map',
    title: '映射反转与合并',
    spec: '导出函数 invertMap(obj)：把「字符串键 -> 字符串值」的普通对象反转为「原值 -> 原键数组」，同一原值对应多个键时按键名字典序排序后放进数组，输出对象自身的键也按字典序排列（JSON.stringify 顺序敏感，请用排序后的键构建返回对象）。',
    buggy: `function invertMap(obj) { const r={}; for(const [k,v] of Object.entries(obj)) r[v]=k; return r; }\nmodule.exports = { invertMap };\n`,
    tests: `const r = mod.invertMap({ b:'x', a:'x', c:'y' }); assert.deepEqual(r, { x:['a','b'], y:['c'] }); assert.equal(Object.keys(r)[0], 'x');
assert.deepEqual(mod.invertMap({}), {});`,
  },
  {
    slug: 'fixed-window-rate',
    title: '固定窗口限流判定',
    spec: '导出函数 allowRequests(timestamps, windowMs, limit)：timestamps 为升序毫秒时间戳数组，从每个窗口起点（初始为首个请求时刻，此后为上一个窗口起点 + windowMs）起一个 windowMs 固定窗口内最多放行 limit 个请求；窗口外的请求开启新窗口。返回与输入等长的布尔数组表示对应请求是否放行。',
    buggy: `function allowRequests(ts, w, limit) { return ts.map(()=>true); }\nmodule.exports = { allowRequests };\n`,
    tests: `assert.deepEqual(mod.allowRequests([0,10,20,30,40,100,101], 50, 2), [true,true,false,false,false,true,true]);
assert.deepEqual(mod.allowRequests([], 10, 1), []); assert.deepEqual(mod.allowRequests([0,5,9], 10, 3), [true,true,true]);`,
  },
];

export const CODING_TASKS: TaskPack[] = SPECS.map((s) => ({
  id: `w65-code-${s.slug}`,
  name: s.title,
  prompt: `请修复工作区 src/solution.cjs 中的 CommonJS 模块（保持文件名与导出格式不变，不引入外部依赖，只用 Node 内置能力）。\n需求规约：\n${s.spec}\n修改完成后请自行核对逻辑正确性，确保导出名称与参数个数符合规约。`,
  setup(workspace) {
    put(workspace, 'src/solution.cjs', s.buggy);
    put(workspace, 'README.md', `# ${s.title}\n\n${s.spec}\n`);
  },
  checks(workspace) {
    return [codeCheck(workspace, s.tests)];
  },
}));
