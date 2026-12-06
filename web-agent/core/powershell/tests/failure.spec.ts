import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { commandFailureOutcome } from '../timeout';

describe('commandFailureOutcome', () => {
  test('只读命令失败不改副作用状态', () => {
    assert.equal(commandFailureOutcome(true, 'boom'), 'not_started');
  });

  test('解析错误说明命令未执行，标 not_started', () => {
    assert.equal(commandFailureOutcome(false, 'ParserError: MissingEndParenthesisInMethodCall'), 'not_started');
  });

  test('已执行的写入命令非零退出不按“结果未知”终止当前 run', () => {
    assert.equal(commandFailureOutcome(false, 'Set-Content: access denied'), 'applied');
  });
});
