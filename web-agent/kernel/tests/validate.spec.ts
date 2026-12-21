import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateAgainstSchema, validateToolArguments } from '../validate';
import type { ToolDef } from '../types';

describe('JSONSchema 子集校验', () => {
  it('对象中的 undefined 与 JSON 序列化后的缺省字段具有相同语义', () => {
    const schema = {
      type: 'object',
      required: ['name'],
      maxProperties: 1,
      additionalProperties: false,
      properties: { name: { type: 'string' }, limit: { type: 'integer' } },
    };
    assert.deepEqual(validateAgainstSchema({ name: 'ok', limit: undefined, extra: undefined }, schema), []);
    assert.ok(validateAgainstSchema({ name: undefined }, schema).some((issue) => issue.includes('缺少必填字段')));
    assert.ok(validateAgainstSchema(Object.create({ name: 'inherited' }), schema).some((issue) => issue.includes('缺少必填字段')));
  });
  it('校验 required、类型、枚举和数值边界', () => {
    const schema = {
      type: 'object',
      required: ['name', 'count'],
      additionalProperties: false,
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 8 },
        count: { type: 'integer', minimum: 1, maximum: 5 },
        mode: { type: 'string', enum: ['fast', 'safe'] },
      },
    };
    assert.deepEqual(validateAgainstSchema({ name: 'ok', count: 3, mode: 'safe' }, schema), []);
    const issues = validateAgainstSchema({ name: 'x', count: 9, mode: 'bad', extra: true }, schema);
    assert.ok(issues.some((issue) => issue.includes('minLength')));
    assert.ok(issues.some((issue) => issue.includes('maximum')));
    assert.ok(issues.some((issue) => issue.includes('允许枚举')));
    assert.ok(issues.some((issue) => issue.includes('额外属性')));
  });

  it('校验 patternProperties、minProperties 和 maxProperties', () => {
    const schema = {
      type: 'object',
      minProperties: 1,
      maxProperties: 2,
      patternProperties: {
        '^x-': { type: 'string' },
      },
      additionalProperties: false,
    };
    assert.deepEqual(validateAgainstSchema({ 'x-trace': 'abc' }, schema), []);
    const issues = validateAgainstSchema({ 'x-trace': 1, y: 'no' }, schema);
    assert.ok(issues.some((issue) => issue.includes('期望 string')));
    assert.ok(issues.some((issue) => issue.includes('额外属性')));
  });

  it('校验数组边界和去重', () => {
    const schema = {
      type: 'array',
      minItems: 2,
      maxItems: 3,
      uniqueItems: true,
      items: { type: 'string' },
    };
    assert.deepEqual(validateAgainstSchema(['a', 'b'], schema), []);
    const issues = validateAgainstSchema(['a', 'a'], { ...schema, minItems: 3 });
    assert.ok(issues.some((issue) => issue.includes('minItems')));
    assert.ok(issues.some((issue) => issue.includes('uniqueItems')));
  });

  it('校验 pattern、const 和组合 schema', () => {
    const schema = {
      oneOf: [
        { type: 'string', pattern: '^[a-z]+$' },
        { type: 'integer', const: 42 },
      ],
    };
    assert.deepEqual(validateAgainstSchema('abc', schema), []);
    assert.deepEqual(validateAgainstSchema(42, schema), []);
    assert.ok(validateAgainstSchema('ABC', schema).length > 0);
    assert.ok(validateAgainstSchema(7, schema).length > 0);
  });

  it('工具参数直接复用同一校验器', () => {
    const tool: ToolDef = {
      version: '2.0.0',
      permissions: [],
      sideEffect: 'external',
      outputSchema: {},
      name: 'demo',
      description: 'demo',
      parameters: {
        type: 'object',
        required: ['path'],
        additionalProperties: false,
        properties: {
          path: { type: 'string', pattern: '^[a-z/]+\\.md$' },
          limit: { type: 'integer', exclusiveMinimum: 0, exclusiveMaximum: 100 },
        },
      },
      handler: async () => ({ ok: true }),
    };
    assert.deepEqual(validateToolArguments(tool, { path: 'docs/a.md', limit: 10 }), []);
    const issues = validateToolArguments(tool, { path: 'DOCS/A.txt', limit: 100, extra: 1 });
    assert.ok(issues.some((issue) => issue.includes('pattern')));
    assert.ok(issues.some((issue) => issue.includes('exclusiveMaximum')));
    assert.ok(issues.some((issue) => issue.includes('额外属性')));
  });

  it('number 拒绝 NaN 与 Infinity（JSON 序列化会静默改写成 null）', () => {
    const schema = { type: 'object', properties: { n: { type: 'number' } } };
    assert.deepEqual(validateAgainstSchema({ n: 1.5 }, schema), [], '有限数字应通过');
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const issues = validateAgainstSchema({ n: value }, schema);
      assert.equal(issues.length, 1, `${String(value)} 必须被拒绝`);
      // 提示不能是「期望 number，实际 number」这种自相矛盾的说法
      assert.match(issues[0] ?? '', new RegExp(`实际 ${String(value).replace(/[-+]/g, '\\$&')}`));
      assert.equal(JSON.stringify({ n: value }), '{"n":null}', '序列化确实会改写为非 null 之外的值');
    }
  });

  it('minimum/maximum 不再对非有限值静默失效', () => {
    const schema = { type: 'number', minimum: 1, maximum: 5 };
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.ok(validateAgainstSchema(value, schema).length > 0, `${String(value)} 不应通过区间校验`);
    }
    assert.deepEqual(validateAgainstSchema(3, schema), []);
  });
});
