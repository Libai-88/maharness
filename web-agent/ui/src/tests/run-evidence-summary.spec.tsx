import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RunEvidenceSummary from '../components/RunEvidenceSummary';
import { runsApi } from '../run-api';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('RunEvidenceSummary 目标闭环展示', () => {
  it('同时展示交付证据与目标闭环未满足项和下一步动作', async () => {
    vi.spyOn(runsApi, 'evidence').mockResolvedValue({
      pack: {
        status: 'partial',
        version: 2,
        riskHint: { level: 'unknown', tags: [] },
        summary: { done: [], notDone: [], verified: [], unverified: ['缺少机器验收'] },
        openRisks: [],
        skippedChecks: [],
      } as never,
      goal: {
        runId: 'run-1',
        objective: '交付报告',
        status: 'partial',
        evidenceStatus: 'partial',
        evidenceVersion: 2,
        context: { runId: 'run-1', invalidated: [], fresh: true, signature: 'ctx' },
        plan: { objective: '交付报告', steps: [{ title: '完成报告', status: 'in_progress' }], completed: false, current: 0 },
        unmet: ['计划未完成：交付报告（剩余 1 步）'],
        risks: [],
        nextActions: ['完成计划剩余步骤并更新计划状态'],
        signature: 'goal',
      },
    });
    render(<RunEvidenceSummary runId="run-1" />);
    expect(await screen.findByText('目标闭环')).toBeTruthy();
    expect(screen.getByText('目标未闭环')).toBeTruthy();
    expect(screen.getByText(/计划未完成：交付报告/)).toBeTruthy();
    expect(screen.getByText(/下一步：完成计划剩余步骤/)).toBeTruthy();
  });
});
