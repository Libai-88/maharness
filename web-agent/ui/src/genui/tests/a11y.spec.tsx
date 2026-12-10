import { render } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { View } from '../View';
import { VALID_FIXTURES } from '../fixtures';

describe('View accessibility', () => {
  it('8 个正常 fixture 没有 serious / critical 级 axe 违规', async () => {
    for (const fixture of VALID_FIXTURES) {
      const { container, unmount } = render(<View payload={fixture.payload} />);
      const result = await axe.run(container, {
        rules: {
          // jsdom 没有真实绘制，颜色对比度只能在浏览器 e2e 里测。
          'color-contrast': { enabled: false },
        },
      });
      const serious = result.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical');
      expect(
        serious.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target) })),
        fixture.id,
      ).toEqual([]);
      unmount();
    }
  }, 20_000);
});
