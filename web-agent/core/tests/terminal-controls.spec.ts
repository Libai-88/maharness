import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { stripTerminalControls } from '../terminal-controls';

describe('terminal control stripping', () => {
  test('removes CSI clear-screen and preserves surrounding text', () => {
    assert.equal(stripTerminalControls('\u001b[2Jhello\u001b[0m'), 'hello');
  });

  test('removes OSC clipboard payloads terminated by BEL or ST', () => {
    assert.equal(stripTerminalControls('\u001b]52;c;SGVsbG8=\u0007ok'), 'ok');
    assert.equal(stripTerminalControls('\u001b]8;;https://example.com\u001b\\link'), 'link');
  });

  test('removes DCS and charset sequences without leaving ESC', () => {
    assert.equal(stripTerminalControls('\u001bP1;2|payload\u001b\\done'), 'done');
    assert.equal(stripTerminalControls('\u001b(0box\u001b(B'), 'box');
  });

  test('normalizes carriage returns so progress output cannot overwrite lines', () => {
    assert.equal(stripTerminalControls('first\rsecond\r\nthird'), 'first\nsecond\nthird');
  });

  test('keeps normal Chinese, emoji, tabs and newlines', () => {
    const text = '中文\temoji 😀\n第二行';
    assert.equal(stripTerminalControls(text), text);
  });

  test('drops remaining C0/C1 controls but not common whitespace', () => {
    assert.equal(stripTerminalControls('a\u0000b\u0007c\u009b2Jd'), 'abcd');
  });
});
