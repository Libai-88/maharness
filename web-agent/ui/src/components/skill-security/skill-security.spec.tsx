import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extractSkillReview, type SkillRiskReport } from '../../skill-security-api';
import { SkillRiskDialog } from './SkillRiskDialog';
import SkillSecuritySection from './SkillSecuritySection';

const report: SkillRiskReport = {
  skillName: 'demo-skill',
  scannedFiles: 2,
  score: 85,
  maxSeverity: 'critical',
  findings: [
    {
      ruleId: 'pipe-remote-shell',
      title: '远程脚本直接管道执行',
      severity: 'critical',
      file: 'SKILL.md',
      line: 6,
      evidence: 'curl x | sh',
      advice: '改为下载审查后运行',
    },
  ],
  dependencies: [],
  signature: { status: 'unsigned' },
  treeHash: 'a'.repeat(64),
};

describe('技能供应链安全 UI', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/skills/security/policy')) {
          return new Response(
            JSON.stringify({
              ok: true,
              policy: {
                blockThreshold: 'critical',
                ackThreshold: 'high',
                signatureMode: 'warn',
                trustedPublishers: [{ keyId: 'k1', label: '官方团队', fingerprint: 'sha256:abc', publicKeyPem: 'pem', addedAt: 1 }],
                updatedAt: 1,
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/skills/security/scan')) {
          expect(JSON.parse(String(init?.body)).path).toBe('D:\\skill-demo');
          return new Response(
            JSON.stringify({ ok: true, report, decision: { decision: 'block', reasons: ['命中阻断阈值'], acknowledged: false } }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          );
        }
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
  });

  it('extractSkillReview 只识别带完整报告详情的 409/422 异常', () => {
    const ok = extractSkillReview(
      Object.assign(new Error('需要确认'), {
        code: 'SKILL_RISK_ACK_REQUIRED',
        detail: { review: { report, decision: { decision: 'ack-required' } } },
      }),
    );
    expect(ok?.code).toBe('SKILL_RISK_ACK_REQUIRED');
    expect(extractSkillReview(new Error('普通网络错误'))).toBeNull();
    expect(extractSkillReview(Object.assign(new Error('坏 code'), { code: 'SKILL_SECURITY_BLOCKED', detail: {} }))).toBeNull();
  });

  it('SkillRiskDialog：ack-required 可确认重试，block 只读不给强装按钮', async () => {
    const onConfirm = vi.fn(async () => undefined);
    const onClose = vi.fn();
    const { rerender } = render(
      <SkillRiskDialog
        state={{
          title: '审查',
          report,
          decision: { decision: 'ack-required', reasons: [], acknowledged: false },
          mode: 'confirm',
          onConfirm,
        }}
        onClose={onClose}
      />,
    );
    expect(screen.getByText('远程脚本直接管道执行')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '我已审查风险，仍然安装' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    rerender(
      <SkillRiskDialog
        state={{ title: '阻断', report, decision: { decision: 'block', reasons: [], acknowledged: false }, mode: 'preview' }}
        onClose={onClose}
      />,
    );
    expect(screen.queryByRole('button', { name: '我已审查风险，仍然安装' })).toBeNull();
  });

  it('SkillSecuritySection 展示受信发布者并支持目录安全体检渲染报告', async () => {
    render(<SkillSecuritySection />);
    await waitFor(() => expect(screen.getByText('官方团队')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('技能目录路径'), { target: { value: 'D:\\skill-demo' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描目录' }));
    await waitFor(() => expect(screen.getByText('远程脚本直接管道执行')).toBeTruthy());
    expect(screen.getByText('官方团队')).toBeTruthy();
  });
});
