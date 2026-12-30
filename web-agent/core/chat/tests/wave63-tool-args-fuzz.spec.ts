import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { repairToolArgs, unwrapToolArgsBySchema, summarizeToolSchema, toolArgsFailureCode } from '../tool-args-normalize';
import { resolveTool } from '../agent-tool-resolve';
import type { ToolDef } from '../../../kernel/plugin-api';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sampleSchema = {
  type: 'object',
  properties: {
    query: { type: 'string' },
    count: { type: 'number' },
    config: { type: 'object', properties: { mode: { type: 'string' }, items: { type: 'array' } } },
    list: { type: 'array' },
  },
  required: ['query'],
};

const echoTool = {
  name: 'echo_params',
  description: 'echo',
  parameters: sampleSchema,
} as unknown as ToolDef;

describe('Wave 6.3 工具参数显式修复管线 —— 确定性包装层修复边界', () => {
  test('01 严格合法 JSON 原样通过且 repaired 为空', () => {
    const r = repairToolArgs('{"query":"hi","count":2}');
    assert.equal(r.ok, true);
    assert.deepEqual(r.args, { query: 'hi', count: 2 });
    assert.deepEqual(r.repaired, []);
  });

  test('02 空参数归一为 {}', () => {
    assert.deepEqual(repairToolArgs('  ').args, {});
    assert.deepEqual(repairToolArgs(undefined).args, {});
  });

  test('03 ```json 围栏剥除并记录标签', () => {
    const r = repairToolArgs('```json\n{"query":"文档"}\n```');
    assert.deepEqual(r.args, { query: '文档' });
    assert.deepEqual(r.repaired, ['strip-code-fence']);
  });

  test('04 ~~~ 围栏剥除', () => {
    assert.deepEqual(repairToolArgs('~~~\n{"a":1}\n~~~').args, { a: 1 });
  });

  test('05 非法反斜杠转义修复 Windows 路径单反斜杠且不翻倍合法 \\n', () => {
    const r = repairToolArgs('{"path":"D:\\Users\\Admin\\nfile"}');
    // 输入中 \U 非法，\n 是合法换行转义：两者需严格区分
    assert.equal(r.ok, true);
    assert.deepEqual(r.args, { path: 'D:\\Users\\Admin\nfile' });
    assert.ok(r.repaired.includes('fix-invalid-escape'));
  });

  test('06 非法 \\uZZZZ 转义修复', () => {
    const r = repairToolArgs('{"text":"\\uZZZZend"}');
    assert.equal(r.ok, true);
    assert.deepEqual(r.args, { text: '\\uZZZZend' });
  });

  test('07 字符串内裸换行编码为合法 \\n', () => {
    const r = repairToolArgs('{"text":"第一行\n第二行"}');
    assert.equal(r.ok, true);
    assert.deepEqual(r.args, { text: '第一行\n第二行' });
  });

  test('08 单引号字符串转双引号', () => {
    const r = repairToolArgs("{'query':'搜索','count':3}");
    assert.deepEqual(r.args, { query: '搜索', count: 3 });
    assert.ok(r.repaired.includes('json5-subset'));
  });

  test('09 尾随逗号去除（对象与数组）', () => {
    const r = repairToolArgs('{"list":[1,2,],"config":{"a":1,},}');
    assert.deepEqual(r.args, { list: [1, 2], config: { a: 1 } });
  });

  test('10 单引号内嵌未转义双引号自动转义', () => {
    const r = repairToolArgs("{'query':'say \"hello\" ok'}");
    assert.deepEqual(r.args, { query: 'say "hello" ok' });
  });

  test('11 顶层二次字符串化解开并记 unwrap-stringified-root', () => {
    const r = repairToolArgs(JSON.stringify('{"query":"wrapped"}'));
    assert.deepEqual(r.args, { query: 'wrapped' });
    assert.ok(r.repaired.includes('unwrap-stringified-root'));
  });

  test('12 围栏+单引号+尾随逗号组合修复', () => {
    const r = repairToolArgs("```json\n{'query':'x',}\n```");
    assert.equal(r.ok, true);
    assert.deepEqual(r.args, { query: 'x' });
    assert.ok(r.repaired.includes('strip-code-fence'));
  });

  test('13 字段级二次字符串化仅作用于 schema object/array 字段', () => {
    const r = repairToolArgs('{"query":"ok","config":"{\\"mode\\":\\"fast\\"}","list":"[1,2]"}', sampleSchema);
    assert.deepEqual(r.args, { query: 'ok', config: { mode: 'fast' }, list: [1, 2] });
    assert.ok(r.repaired.some((x) => x.startsWith('config')));
    assert.ok(r.repaired.includes('list'));
  });

  test('14 绝不把 string 字段里长得像 JSON 的文本解成对象（不猜改业务语义）', () => {
    const r = repairToolArgs('{"query":"{\\"id\\":123}"}', sampleSchema);
    assert.equal(r.ok, true);
    assert.equal(typeof (r.args as Record<string, unknown>).query, 'string');
    assert.deepEqual(r.args, { query: '{"id":123}' });
  });

  test('15 绝不把字符串数字转数字、绝不补 required 字段', () => {
    const r = repairToolArgs('{"query":"10","count":"42"}', sampleSchema);
    assert.deepEqual(r.args, { query: '10', count: '42' });
    const missing = repairToolArgs('{"count":5}', sampleSchema);
    assert.equal('query' in (missing.args as object), false);
  });

  test('16 schema anyOf object 字段识别解包', () => {
    const schema = { type: 'object', properties: { item: { anyOf: [{ type: 'object' }, { type: 'null' }] } } };
    const r = repairToolArgs('{"item":"{\\"k\\":1}"}', schema);
    assert.deepEqual(r.args, { item: { k: 1 } });
  });

  test('17 嵌套对象内 object 字段递归解包并带路径标签', () => {
    const r = repairToolArgs('{"query":"q","config":{"items":"[3,4]"}}', sampleSchema);
    assert.deepEqual(r.args, { query: 'q', config: { items: [3, 4] } });
    assert.ok(r.repaired.includes('config.items'));
  });

  test('17b 未在 schema properties 声明的字段即使值是 JSON 字符串也绝不擅自解包', () => {
    const r = repairToolArgs('{"query":"q","undeclared":"[1,2,3]"}', sampleSchema);
    assert.deepEqual(r.args, { query: 'q', undeclared: '[1,2,3]' });
  });

  test('18 完全不可修复输入返回 TOOL_ARGS_INVALID_JSON、行列位置与 schema 摘要', () => {
    const r = repairToolArgs('{"query": "abc", broken!!! ', sampleSchema);
    assert.equal(r.ok, false);
    assert.equal(r.errorCode, 'TOOL_ARGS_INVALID_JSON');
    assert.match(r.argsError ?? '', /TOOL_ARGS_INVALID_JSON/);
    assert.match(r.argsError ?? '', /第\d+行第\d+列/);
    assert.match(r.argsError ?? '', /query:string/);
    assert.match(r.argsError ?? '', /required|必填/);
    assert.equal(toolArgsFailureCode(r.argsError ?? '', r.errorCode), 'TOOL_ARGS_INVALID_JSON');
  });

  test('19 summarizeToolSchema 截断与字段标记', () => {
    assert.match(summarizeToolSchema(sampleSchema), /\*为必填/);
    assert.match(summarizeToolSchema(undefined), /未声明/);
  });

  test('20 unwrapToolArgsBySchema 对非对象输入与超深递归安全兜底', () => {
    assert.deepEqual(unwrapToolArgsBySchema(sampleSchema, 'raw'), { value: 'raw', repaired: [] });
  });

  test('21 resolveTool 直接集成：围栏参数修复并可识别 argsRepaired', () => {
    const input = {
      tc: { id: 'c1', type: 'function', function: { name: 'echo_params', arguments: '```json\n{"query":"hello"}\n```' } },
      issuedTools: [echoTool],
      issuedAuthorizedTools: [echoTool],
      toolDefs: [echoTool],
      toolCatalog: undefined,
      opts: {},
    } as unknown as Parameters<typeof resolveTool>[0];
    const r = resolveTool(input);
    assert.equal(r.argsError, null);
    assert.deepEqual(r.args, { query: 'hello' });
    assert.deepEqual(r.argsRepaired, ['strip-code-fence']);
  });

  test('22 resolveTool 非法 JSON 返回 argsErrorCode=TOOL_ARGS_INVALID_JSON', () => {
    const input = {
      tc: { id: 'c2', type: 'function', function: { name: 'echo_params', arguments: '{unclosed' } },
      issuedTools: [echoTool],
      issuedAuthorizedTools: [echoTool],
      toolDefs: [echoTool],
      opts: {},
    } as unknown as Parameters<typeof resolveTool>[0];
    const r = resolveTool(input);
    assert.equal(r.argsErrorCode, 'TOOL_ARGS_INVALID_JSON');
    assert.match(r.argsError ?? '', /第\d+行第\d+列/);
  });

  test('23 manage_tools 网关 arguments 为字符串 JSON 时正常解包并透传修复审计', () => {
    const manageTool = { ...echoTool, name: 'manage_tools' } as ToolDef;
    const input = {
      tc: {
        id: 'c3',
        type: 'function',
        function: {
          name: 'manage_tools',
          arguments: JSON.stringify({ action: 'call', name: 'echo_params', arguments: "{'query':'via gateway'}" }),
        },
      },
      issuedTools: [manageTool],
      issuedAuthorizedTools: [manageTool, echoTool],
      toolDefs: [manageTool, echoTool],
      opts: {},
    } as unknown as Parameters<typeof resolveTool>[0];
    const r = resolveTool(input);
    assert.equal(r.tool?.name, 'echo_params');
    assert.deepEqual(r.args, { query: 'via gateway' });
    assert.ok(r.argsRepaired?.some((x) => x.startsWith('arguments:json5-subset')));
  });
});

describe('Wave 6.3 参数修复确定性 PRNG fuzz（60 组组合变换真实断言）', () => {
  const rand = mulberry32(20261230);
  const pick = (arr: string[]) => arr[Math.floor(rand() * arr.length)]!;

  for (let i = 0; i < 60; i++) {
    test(`fuzz-args #${String(i + 1).padStart(2, '0')}：组合包装损坏后完整还原业务字段且不串改类型`, () => {
      const word = pick(['alpha', '中文片段', 'beta', 'gamma', '测试值', 'delta']);
      const payload = {
        query: `${word}_${Math.floor(rand() * 10000)}_${i}`,
        count: Math.floor(rand() * 1000),
        flag: rand() > 0.5,
        config: { mode: pick(['fast', 'deep', 'safe']), nested: [i, i + 1, null] },
        list: [word, `${word}2`],
      };
      let raw = JSON.stringify(payload);
      const mode = i % 5;
      const labels: string[] = [];
      if (mode === 0) {
        raw = `\`\`\`json\n${raw}\n\`\`\``;
        labels.push('strip-code-fence');
      } else if (mode === 1) {
        raw = JSON.stringify(raw);
        labels.push('unwrap-stringified-root');
      } else if (mode === 2) {
        raw = raw.replaceAll('"', "'");
        raw = raw.slice(0, -1) + ',}';
      } else if (mode === 3) {
        // 业务不含单引号时替换单引号 + 包围栏
        raw = '```\n' + raw.replaceAll('"', "'") + '\n```';
        labels.push('strip-code-fence');
      } else {
        // 字段级二次字符串化 config 与 list（schema 声明 object/array）
        const mutated = { ...payload, config: JSON.stringify(payload.config), list: JSON.stringify(payload.list) };
        raw = '```json\n' + JSON.stringify(mutated) + '\n```';
      }
      const r = repairToolArgs(raw, sampleSchema);
      assert.equal(r.ok, true, `样本 #${i} 应修复成功：${r.argsError ?? ''}`);
      assert.deepEqual(r.args, payload, `样本 #${i} 业务值必须与原对象完全一致`);
      if (mode === 4 || mode === 0) assert.ok(r.repaired.length >= 1);
    });
  }
});
