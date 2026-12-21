import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateTaskContract, verifyTaskContract } from '../task-verifier';

describe('task verifier', () => {
  test('运行时 schema 拒绝损坏的任务契约', () => {
    assert.deepEqual(validateTaskContract({ objective: '', acceptance: [{ type: 'unknown' } as never], risk: 'urgent' as never }), [
      'objective 必须是非空字符串',
      'risk 必须是 low/medium/high',
      'acceptance[0].type 不受支持',
    ]);
    const result = verifyTaskContract(
      { objective: '', acceptance: [{ type: 'output_contains', value: '' }] },
      {
        answer: 'done',
        toolResults: [],
        sandboxRoot: process.cwd(),
      },
    );
    assert.equal(result.status, 'failed');
    assert.equal(result.verified, false);
    assert.ok(result.evidence[0]?.detail.includes('schema'));
  });

  test('运行时 schema 校验推断置信度，拒绝越界值', () => {
    assert.deepEqual(
      validateTaskContract({
        objective: 'x',
        acceptance: [],
        inference: {
          confidence: 2,
          basis: 'inferred',
          needsConfirmation: true,
          rationale: 'x',
        },
      }),
      ['inference.confidence 必须是 0 到 1 之间的数'],
    );
  });
  test('没有验收条件不能证明完成', () => {
    const result = verifyTaskContract(
      { objective: 'finish', acceptance: [] },
      {
        answer: 'done',
        toolResults: [],
        sandboxRoot: process.cwd(),
      },
    );
    assert.equal(result.verified, false);
    assert.equal(result.status, 'failed');
  });
  test('验证文本、工具和文件条件', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-task-'));
    try {
      mkdirSync(join(root, 'out'));
      writeFileSync(join(root, 'out', 'result.txt'), '完成：42', 'utf8');
      const result = verifyTaskContract(
        {
          objective: '生成结果',
          acceptance: [
            { type: 'output_contains', value: '完成' },
            { type: 'output_matches', pattern: '42' },
            { type: 'tool_succeeded', name: 'write_file' },
            { type: 'file_exists', path: 'out/result.txt' },
            { type: 'file_contains', path: 'out/result.txt', value: '42' },
          ],
        },
        { answer: '完成：42', toolResults: [{ name: 'write_file', ok: true }], sandboxRoot: root },
      );
      assert.equal(result.verified, true);
      assert.equal(result.status, 'verified');
      assert.equal(result.evidence.length, 5);
      assert.ok(result.evidence.every((e) => e.detail.length > 0));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('一部分条件满足时返回 partial 并保留每项证据', () => {
    const result = verifyTaskContract(
      {
        objective: '部分完成',
        acceptance: [
          { type: 'output_contains', value: 'ready' },
          { type: 'tool_succeeded', name: 'publish' },
        ],
      },
      { answer: 'ready', toolResults: [], sandboxRoot: process.cwd() },
    );
    assert.equal(result.status, 'partial');
    assert.equal(result.verified, false);
    assert.deepEqual(
      result.checks.map((c) => c.ok),
      [true, false],
    );
    assert.equal(result.evidence.length, 2);
  });

  test('tool_evidence 必须匹配工具返回的结构化证据', () => {
    const criterion = { type: 'tool_evidence' as const, name: 'write_file', kind: 'file' as const, refContains: 'out/result.txt' };
    const matched = verifyTaskContract(
      { objective: '证明写入', acceptance: [criterion] },
      {
        answer: '完成',
        toolResults: [
          { name: 'write_file', ok: true, evidence: [{ kind: 'file', label: '已写入 out/result.txt', ref: 'out/result.txt' }] },
        ],
        sandboxRoot: process.cwd(),
      },
    );
    assert.equal(matched.status, 'verified');
    assert.equal(matched.evidence[0]?.source, 'tool');
    assert.match(matched.evidence[0]?.detail ?? '', /out\/result\.txt/);

    const missing = verifyTaskContract(
      { objective: '证明写入', acceptance: [criterion] },
      {
        answer: '完成',
        toolResults: [{ name: 'write_file', ok: true }],
        sandboxRoot: process.cwd(),
      },
    );
    assert.equal(missing.status, 'failed');
    assert.match(missing.checks[0]?.reason ?? '', /没有匹配的证据/);
  });

  test('单项验证异常仍保留与检查项一一对应的证据顺序', () => {
    // 用「对目录做 file_contains」制造真实的逐条异常：读取目录会抛 EISDIR。
    // （非法正则在契约校验阶段就被拒绝，不再进入逐条验证。）
    const root = mkdtempSync(join(tmpdir(), 'mh-task-seq-'));
    try {
      mkdirSync(join(root, 'adir'));
      const result = verifyTaskContract(
        {
          objective: 'criterion error',
          acceptance: [
            { type: 'file_contains', path: 'adir', value: 'x' },
            { type: 'output_contains', value: 'later' },
          ],
        },
        { answer: 'later', toolResults: [], sandboxRoot: root },
      );
      assert.deepEqual(
        result.checks.map((c) => c.ok),
        [false, true],
      );
      assert.equal(result.evidence.length, result.checks.length, '证据必须与检查项一一对应');
      assert.equal(result.evidence[0]?.source, 'filesystem');
      assert.match(result.evidence[0]?.detail ?? '', /验证异常/);
      assert.equal(result.evidence[1]?.detail, '答案包含：later');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('拒绝越界文件条件', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-task-'));
    try {
      const result = verifyTaskContract(
        { objective: '越界', acceptance: [{ type: 'file_exists', path: '../secret' }] },
        {
          answer: '',
          toolResults: [],
          sandboxRoot: root,
        },
      );
      assert.equal(result.verified, false);
      assert.match(result.checks[0].reason ?? '', /越界/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('非法 output_matches 正则在契约校验阶段即拒绝，不伪装成「答案未匹配」', () => {
    const invalid = { objective: 'o', acceptance: [{ type: 'output_matches' as const, pattern: '(' }] };
    const issues = validateTaskContract(invalid);
    assert.equal(issues.length, 1);
    assert.match(issues[0] ?? '', /不是合法正则/);
    const result = verifyTaskContract(invalid, { answer: 'anything', toolResults: [], sandboxRoot: process.cwd() });
    assert.equal(result.status, 'failed');
    assert.ok(result.evidence[0]?.detail.includes('schema'), '应报告为契约错误而非答案未匹配');

    const badFlags = { objective: 'o', acceptance: [{ type: 'output_matches' as const, pattern: 'h', flags: 'zzz' }] };
    assert.match(validateTaskContract(badFlags)[0] ?? '', /不是合法正则/);

    assert.deepEqual(validateTaskContract({ objective: 'o', acceptance: [{ type: 'output_matches', pattern: '^ok$' }] }), []);
  });

  test('文件验收经真实路径校验，符号链接不能读到沙箱外内容', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-task-link-'));
    const outside = mkdtempSync(join(tmpdir(), 'mh-task-out-'));
    try {
      writeFileSync(join(outside, 'secret.txt'), 'TOP-SECRET-PAYLOAD');
      mkdirSync(join(root, 'inner'));
      writeFileSync(join(root, 'inner', 'ok.txt'), 'INNER-CONTENT');
      try {
        symlinkSync(outside, join(root, 'escape'), 'junction');
      } catch {
        return; // 平台不支持链接创建时跳过该断言
      }
      const check = (criterion: Parameters<typeof verifyTaskContract>[0]['acceptance'][number]) =>
        verifyTaskContract({ objective: 'o', acceptance: [criterion] }, { answer: '', toolResults: [], sandboxRoot: root });

      assert.equal(check({ type: 'file_exists', path: 'escape/secret.txt' }).verified, false, '链接不得被当作沙箱内文件');
      assert.equal(check({ type: 'file_contains', path: 'escape/secret.txt', value: 'TOP-SECRET-PAYLOAD' }).verified, false);
      assert.equal(check({ type: 'file_exists', path: 'inner/ok.txt' }).verified, true, '沙箱内正常文件仍应通过');
      assert.equal(check({ type: 'file_contains', path: 'inner/ok.txt', value: 'INNER-CONTENT' }).verified, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
