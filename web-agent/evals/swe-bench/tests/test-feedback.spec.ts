import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildTestFailureDigest, TEST_FEEDBACK_MAX_CHARS } from '../test-feedback';

describe('buildTestFailureDigest', () => {
  it('pytest 失败输出抽取失败用例与期望/实际断言行', () => {
    const out = [
      '.F                                                                       [100%]',
      '=================================== FAILURES ===================================',
      '_________________________________ test_parse __________________________________',
      '    def test_parse():',
      '>       assert parse("x") == {"ok": True}',
      "E       AssertionError: assert None == {'ok': True}",
      "E       +  where None = parse('x')",
      '=========================== short test summary info ============================',
      "FAILED tests/test_parse.py::test_parse - AssertionError: assert None == {'ok': True}",
      '1 failed in 0.12s',
    ].join('\n');
    const digest = buildTestFailureDigest(out);
    assert.ok(digest);
    assert.match(digest, /失败用例/);
    assert.match(digest, /FAILED tests\/test_parse\.py::test_parse/);
    assert.match(digest, /AssertionError: assert None ==/);
    assert.match(digest, /期望 vs 实际/);
  });

  it('unittest 失败输出识别 AssertionError 期望/实际行', () => {
    const out = [
      '======================================================================',
      'FAIL: test_add (tests.test_calc.CalcTest)',
      '----------------------------------------------------------------------',
      'Traceback (most recent call last):',
      '  File "tests/test_calc.py", line 3, in test_add',
      '    self.assertEqual(add(1, 2), 4)',
      'AssertionError: 3 != 4',
    ].join('\n');
    const digest = buildTestFailureDigest(out);
    assert.ok(digest);
    assert.match(digest, /FAIL: test_add/);
    assert.match(digest, /AssertionError: 3 != 4/);
  });

  it('普通构建/查询输出不生成摘要', () => {
    assert.equal(buildTestFailureDigest('npm run build 成功，0 error'), null);
    assert.equal(buildTestFailureDigest(''), null);
  });

  it('摘要严格受字符预算约束', () => {
    const line = 'FAILED tests/test_long.py::test_case_with_really_long_name - AssertionError: expected value does not match actual value';
    const out = Array.from({ length: 80 }, () => line).join('\n');
    const digest = buildTestFailureDigest(out);
    assert.ok(digest);
    assert.ok(digest.length <= TEST_FEEDBACK_MAX_CHARS);
  });
});
