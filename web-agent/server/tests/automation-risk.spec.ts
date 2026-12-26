import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AutomationDefinition } from '../automations';
import { classifyAutomationRisk } from '../evidence/risk';
import type { AutomationPort } from '../host/ports';
import { automationPorts, type AutomationWithRisk } from '../routes/automation-routes-shared';

describe('自动化风险提示', () => {
  test('网址监听触发高风险并提示外部内容与触发来源检查', () => {
    const hint = classifyAutomationRisk({ prompt: '监控网页更新并整理成报告', trigger: { type: 'url' } });
    assert.equal(hint.level, 'high');
    assert.ok(hint.tags.includes('automation_external_trigger'));
    assert.ok(hint.tags.includes('prompt_injection_sensitive'));
    assert.ok(hint.recommendedChecks.includes('trigger source review'));
    assert.equal(hint.evidenceDisplayHint, 'summary');
  });

  test('手动低风险任务不夸大，写入与凭据关键词升级为高风险', () => {
    const quiet = classifyAutomationRisk({ prompt: '汇总今日完成情况', trigger: { type: 'manual' } });
    assert.equal(quiet.level, 'low');
    assert.deepEqual(quiet.tags, []);
    assert.deepEqual(quiet.recommendedChecks, []);
    const write = classifyAutomationRisk({ prompt: '整理后发送周报到群里', trigger: { type: 'schedule' } });
    assert.ok(write.tags.includes('external_side_effect'));
    assert.equal(write.level, 'high');
    assert.ok(write.recommendedChecks.includes('side-effect check'));
    const secret = classifyAutomationRisk({ prompt: '用账号令牌登录后台', trigger: { type: 'manual' } });
    assert.ok(secret.tags.includes('security_sensitive'));
    assert.equal(secret.level, 'high');
    const fileWatch = classifyAutomationRisk({ prompt: '有新文件时整理摘要', trigger: { type: 'file' } });
    assert.ok(fileWatch.tags.includes('automation_external_trigger'));
  });

  test('路由端口为列表与确认响应附加风险提示但不改写状态', () => {
    const item = {
      id: 'a1',
      tenantId: 'default',
      prompt: '抓取网页并生成报告',
      trigger: { type: 'url', url: 'https://example.com' },
      approval: 'pending',
      state: 'draft',
      revision: 1,
    } as unknown as AutomationDefinition;
    const stub = {
      list: () => [item],
      get: () => item,
      occurrences: () => [],
      create: () => item,
      update: () => item,
      confirm: () => ({ ...item, approval: 'confirmed' as const, state: 'active' as const }),
      pause: () => item,
      resume: () => item,
      cancel: () => item,
      runNow: () => ({}),
      cancelRun: () => ({}),
      deliveries: () => [],
      markDeliveryRead: () => ({}),
    } as unknown as AutomationPort;
    const ports = automationPorts(stub);
    assert.ok(ports);
    const listed = ports.read.list('default')[0] as AutomationWithRisk;
    assert.equal(listed.riskHint.level, 'high');
    assert.equal(listed.approval, 'pending');
    const confirmed = ports.write.confirm('default', 'a1', 1) as AutomationWithRisk;
    assert.equal(confirmed.approval, 'confirmed');
    assert.ok(confirmed.riskHint.tags.includes('automation_external_trigger'));
    assert.equal(automationPorts(undefined), undefined);
  });
});
