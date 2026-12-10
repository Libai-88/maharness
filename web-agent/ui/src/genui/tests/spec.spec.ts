import { describe, expect, it } from 'vitest';
import { ALL_FIXTURES, BROKEN_FIXTURES, VALID_FIXTURES } from '../fixtures';
import { isSafeOpenUrl, validateViewPayload } from '../spec';
import { COMPONENT_NAMES } from '../catalog';

describe('View Spec v1 fixtures', () => {
  it('保持 8 正常 + 6 损坏，共 14 个', () => {
    expect(VALID_FIXTURES).toHaveLength(8);
    expect(BROKEN_FIXTURES).toHaveLength(6);
    expect(ALL_FIXTURES).toHaveLength(14);
  });

  it('目录恰好 20 个组件', () => {
    expect(COMPONENT_NAMES).toHaveLength(20);
    expect(new Set(COMPONENT_NAMES).size).toBe(20);
  });

  it('8 个正常 fixture 全部通过，且元素数在预算内', () => {
    for (const fixture of VALID_FIXTURES) {
      const result = validateViewPayload(fixture.payload);
      expect(result.ok, `${fixture.id}: ${JSON.stringify(result.issues)}`).toBe(true);
      expect(result.issues, fixture.id).toHaveLength(0);
      expect(result.stats.elements, fixture.id).toBeLessThanOrEqual(80);
      expect(result.stats.specBytes, fixture.id).toBeLessThanOrEqual(24 * 1024);
    }
  });

  it('6 个损坏 fixture 全部失败，并命中预期 code', () => {
    for (const fixture of BROKEN_FIXTURES) {
      const result = validateViewPayload(fixture.payload);
      expect(result.ok, `${fixture.id} 不应通过`).toBe(false);
      const codes = result.issues.map((issue) => issue.code);
      for (const expected of fixture.expectIssues ?? []) {
        expect(codes, `${fixture.id} 缺少 ${expected}: ${JSON.stringify(codes)}`).toContain(expected);
      }
    }
  });

  it('未知版本不猜，直接失败', () => {
    const fixture = VALID_FIXTURES[0].payload;
    const result = validateViewPayload({ ...fixture, v: 2 });
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain('bad_version');
  });

  it('open 动作只允许安全协议', () => {
    expect(isSafeOpenUrl('https://example.com/a')).toBe(true);
    expect(isSafeOpenUrl('mailto:a@b.com')).toBe(true);
    expect(isSafeOpenUrl('#material=abc')).toBe(true);
    expect(isSafeOpenUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeOpenUrl('data:text/html,<script>1</script>')).toBe(false);
  });

  it('prompt 动作超过 2000 字被前端校验拦下', () => {
    const fixture = structuredClone(VALID_FIXTURES[0].payload);
    fixture.actions = [{ id: 'long', kind: 'prompt', label: '太长', text: 'a'.repeat(2001) }];
    const result = validateViewPayload(fixture);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain('bad_action');
  });
});
