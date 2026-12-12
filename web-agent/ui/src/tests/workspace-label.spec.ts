import { describe, expect, it } from 'vitest';
import { workspaceLabel } from '../workspace-label';

describe('workspaceLabel', () => {
  it('优先使用登记名称', () => {
    expect(workspaceLabel({ name: '  项目甲  ', path: 'D:\\work\\a' })).toBe('项目甲');
  });

  it('团队租户路径回退到项目目录名', () => {
    expect(workspaceLabel({ name: null, path: 'D:\\work\\maharness\\.tenants\\alice' })).toBe('maharness');
  });

  it('普通路径回退到末段目录名', () => {
    expect(workspaceLabel({ path: '/home/alice/code/demo' })).toBe('demo');
  });
});
