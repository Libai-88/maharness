/** 定时任务触发器对非原生模型的容错：缺省时区、中文时间、类型别名、字符串 JSON、6 字段 cron。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertValidTrigger } from '../automation-trigger';

test('周期触发器缺少时区默认宿主时区，中文时间与星期写法可解析', () => {
  const trigger = assertValidTrigger({ type: 'scheduled', time: '上午9点', dayOfWeek: '周一' });
  assert.equal(trigger.type, 'schedule');
  if (trigger.type !== 'schedule') return;
  assert.equal(trigger.recurrence, 'weekly');
  assert.equal(trigger.dayOfWeek, 1);
  assert.equal(trigger.time, '09:00');
  assert.ok(trigger.timeZone.length > 0);
});

test('一次性与文件/URL 类型别名、JSON 字符串触发器兼容', () => {
  const at = Date.now() + 3_600_000;
  const once = assertValidTrigger(JSON.stringify({ kind: 'one-time', when: new Date(at).toISOString() }));
  assert.equal(once.type, 'once');
  if (once.type === 'once') assert.equal(once.at, Date.parse(new Date(at).toISOString()));

  const file = assertValidTrigger({ type: 'watch', filePath: 'data/inbox/a.md' });
  assert.equal(file.type, 'file');
  if (file.type === 'file') assert.equal(file.path, 'data/inbox/a.md');

  const url = assertValidTrigger({ type: 'webhook', href: 'https://example.test/hook' });
  assert.equal(url.type, 'url');
  if (url.type === 'url') assert.equal(url.url, 'https://example.test/hook');
});

test('6 字段秒级 cron 与无 recurrence 的每日时间仍落成标准 schedule 契约', () => {
  const weekdays = assertValidTrigger({ type: 'cron', cron: '0 30 8 * * 1-5', timeZone: 'Asia/Shanghai' });
  assert.equal(weekdays.type, 'schedule');
  if (weekdays.type === 'schedule') {
    assert.equal(weekdays.recurrence, 'weekdays');
    assert.equal(weekdays.time, '08:30');
  }
  const daily = assertValidTrigger({ type: 'schedule', time: '7:05' });
  assert.equal(daily.type, 'schedule');
  if (daily.type === 'schedule') {
    assert.equal(daily.recurrence, 'daily');
    assert.equal(daily.time, '07:05');
  }
  assert.throws(() => assertValidTrigger({ type: 'schedule', time: '09:00', timeZone: 'Mars/Olympus' }), /时区无效/);
  assert.throws(() => assertValidTrigger('{bad json'), /无法解析/);
});
