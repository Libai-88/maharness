/**
 * wave65-l1-replay.spec.ts —— Wave 6.5 Slice 1 L1 回放新校验机制单元测试
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { prepareEvalToolSurface, verifyFileExpectations, verifyToolResultExpectations } from '../fault-hooks';
import { validateEvalCase } from '../manifest';

const baseCase = () => ({
  schemaVersion: 1,
  name: 'unit-case',
  messages: [{ role: 'user', content: 'hi' }],
  requests: [{ chunks: [{ type: 'delta', text: 'ok' }, { type: 'done' }] }],
  expect: { answerContains: ['ok'] },
});

describe('Wave 6.5 L1 回放扩展校验', () => {
  it('validateEvalCase 默认拒绝畸形 arguments，allowMalformedToolArgs=true 时放行非 JSON 字符串但仍拒绝非字符串', () => {
    const mk = (allow: boolean, argStr: string) => ({
      ...baseCase(),
      ...(allow ? { allowMalformedToolArgs: true } : {}),
      requests: [
        {
          chunks: [
            { type: 'tool_call', toolCall: { id: 't1', type: 'function', function: { name: 'write_file', arguments: argStr } } },
            { type: 'done' },
          ],
        },
      ],
    });
    assert.throws(() => validateEvalCase(mk(false, '```json\n{}\n```')), /arguments/);
    assert.doesNotThrow(() => validateEvalCase(mk(true, '```json\n{}\n```')));
    assert.throws(() => validateEvalCase(mk(true, 42)), /无效/);
  });

  it('verifyFileExpectations 正确识别沙箱内落盘内容、缺失文件与越界路径拒绝', () => {
    const base = mkdtempSync(join(existsSync('D:/Temp') ? 'D:/Temp' : tmpdir(), 'mh-w65-fileexp-'));
    const sandboxDir = join(base, 'sandbox');
    mkdirSync(join(sandboxDir, 'out'), { recursive: true });
    writeFileSync(join(sandboxDir, 'out', 'a.txt'), 'hello-wave65', 'utf8');
    try {
      const f1: string[] = [];
      verifyFileExpectations(sandboxDir, { fileContains: { 'out/a.txt': 'wave65' }, fileAbsent: ['out/missing.txt'] }, f1);
      assert.deepEqual(f1, []);

      const f2: string[] = [];
      verifyFileExpectations(
        sandboxDir,
        { fileContains: { 'out/a.txt': 'wrong-content', 'out/no.txt': 'x' }, fileAbsent: ['out/a.txt'] },
        f2,
      );
      assert.equal(f2.length, 3, `应产生 3 条失败，实际：${JSON.stringify(f2)}`);

      const f3: string[] = [];
      verifyFileExpectations(sandboxDir, { fileContains: { 'C:/Windows/system.ini': 'drivers' } }, f3);
      assert.ok(f3.length >= 1, '绝对路径 fileContains 必须被拒绝');
    } finally {
      rmSync(base, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  it('verifyToolResultExpectations 只有工具结果真实包含子串时才通过', () => {
    const summaries = ['codemode:false:{"failure":{"code":"CODEMODE_TIMEOUT"}}', 'read_file:true:status.txt'];
    const okF: string[] = [];
    verifyToolResultExpectations(summaries, ['CODEMODE_TIMEOUT', 'status.txt'], okF);
    assert.deepEqual(okF, []);
    const badF: string[] = [];
    verifyToolResultExpectations(summaries, ['CODEMODE_OK_NEVER'], badF);
    assert.equal(badF.length, 1);
  });

  it('prepareEvalToolSurface 按 name 合并去重、注入 codemode 并选择正确工具面', () => {
    const stub = (name: string, desc?: string) => ({
      name,
      description: desc ?? name,
      parameters: { type: 'object' },
      handler: async () => ({ ok: true }),
    });
    const r1 = prepareEvalToolSurface(
      { useSandboxTools: false, withCodeMode: false, securityAttackCategory: undefined },
      [stub('read_file')],
      [stub('write_file')],
      () => [],
    );
    assert.deepEqual(
      r1.toolsForRun?.map((t) => t.name),
      ['write_file'],
      '传入非空 evalTools 且未开沙箱面时沿用 evalTools 原行为',
    );
    const r0 = prepareEvalToolSurface({ useSandboxTools: false, withCodeMode: false }, [], [], () => []);
    assert.equal(r0.toolsForRun, undefined, 'evalTools 为空且未开启开关时应为 undefined');
    const r2 = prepareEvalToolSurface(
      { useSandboxTools: true, withCodeMode: true, securityAttackCategory: undefined },
      [stub('read_file')],
      [stub('read_file', 'custom')],
      () => [],
    );
    assert.ok(r2.toolsForRun?.some((t) => t.name === 'codemode'));
    assert.equal(r2.toolNames.filter((n) => n === 'read_file').length, 1, '同名工具不得重复出现在合并列表');
  });
});
