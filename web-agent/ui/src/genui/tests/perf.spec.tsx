import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ViewPayload } from '@/generated/ui';
import { View } from '../View';
import { validateViewPayload } from '../spec';

function widePayload(): ViewPayload {
  const elements: ViewPayload['spec']['elements'] = {
    root: {
      type: 'Stack',
      props: { direction: 'column', gap: 'xs' },
      children: Array.from({ length: 79 }, (_, index) => `text-${index}`),
    },
  };
  for (let index = 0; index < 79; index += 1) {
    elements[`text-${index}`] = { type: 'Text', props: { content: `第 ${index + 1} 条记录` } };
  }
  return {
    v: 1,
    spec: { root: 'root', elements },
    meta: { generatedBy: 'model', createdAt: 1765296000000, sourceName: 'perf' },
  };
}

describe('View performance', () => {
  it('80 个元素可完整渲染', () => {
    const payload = widePayload();
    const validation = validateViewPayload(payload);
    expect(validation.ok).toBe(true);
    expect(validation.stats.elements).toBe(80);

    const rendered = render(<View payload={payload} />);
    expect(rendered.container.querySelector('[data-genui="view"]')).not.toBeNull();
    expect(rendered.container.textContent?.match(/第 \d+ 条记录/g)).toHaveLength(79);
  });
});
