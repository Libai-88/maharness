import type { Automation, AutomationCreateInput, AutomationTrigger } from './automation-api';
import { triggerSummary } from './automation-view';

export interface AutomationDraft {
  name: string;
  prompt: string;
  kind: AutomationTrigger['type'];
  at: string;
  recurrence: 'daily' | 'weekdays' | 'weekly' | 'monthly';
  time: string;
  timeZone: string;
  dayOfWeek: string;
  dayOfMonth: string;
  path: string;
  url: string;
  deliveryPolicy: string;
  retryMaxAttempts: string;
  retryBackoffSec: string;
  retryBackoffMultiplier: string;
  misfireGraceMs: string;
  overlapPolicy: 'skip' | 'queue';
}

export interface AutomationTemplate {
  id: string;
  title: string;
  hint: string;
  patch: Partial<AutomationDraft> & Pick<AutomationDraft, 'name' | 'prompt' | 'kind'>;
}

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  {
    id: 'weekly-progress',
    title: '每周一整理项目进展',
    hint: '每周一 09:00 梳理进展与下周计划',
    patch: {
      name: '每周一整理项目进展',
      prompt: '整理本周新增文件，写出进展、风险和下周计划。',
      kind: 'schedule',
      recurrence: 'weekly',
      time: '09:00',
      dayOfWeek: '1',
    },
  },
  {
    id: 'evening-wrap-up',
    title: '每天晚间收尾',
    hint: '每天 21:00 回顾记录与待办',
    patch: {
      name: '每天晚间收尾',
      prompt: '回顾今天的实验记录与待办，整理明天的重点。',
      kind: 'schedule',
      recurrence: 'daily',
      time: '21:00',
    },
  },
  {
    id: 'file-change-summary',
    title: '文件改动后汇总',
    hint: '工作区文件变化时整理变更摘要',
    patch: {
      name: '文件改动后汇总',
      prompt: '文件变化后，阅读变更内容并整理一段摘要。',
      kind: 'file',
      path: '资料/报告.csv',
    },
  },
];

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatPreviewTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function emptyDraft(): AutomationDraft {
  return {
    name: '',
    prompt: '',
    kind: 'once',
    at: '',
    recurrence: 'daily',
    time: '09:00',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
    dayOfWeek: '1',
    dayOfMonth: '1',
    path: '',
    url: '',
    deliveryPolicy: 'inherit',
    retryMaxAttempts: '1',
    retryBackoffSec: '60',
    retryBackoffMultiplier: '2',
    misfireGraceMs: '86400000',
    overlapPolicy: 'skip',
  };
}

function missingBasics(form: AutomationDraft): string[] {
  const missing: string[] = [];
  if (!form.name.trim()) missing.push('名称');
  if (!form.prompt.trim()) missing.push('要执行的任务');
  if (form.kind === 'once' && !Number.isFinite(new Date(form.at).getTime())) missing.push('运行时间');
  return missing;
}

function missingSchedule(form: AutomationDraft): string[] {
  if (form.kind !== 'schedule') return [];
  const missing: string[] = [];
  if (!form.time) missing.push('运行时间');
  if (!form.timeZone.trim()) missing.push('时区');
  if (form.recurrence === 'monthly') {
    const day = Number(form.dayOfMonth);
    if (!Number.isInteger(day) || day < 1 || day > 31) missing.push('每月日期');
  }
  return missing;
}

function missingTarget(form: AutomationDraft): string[] {
  if (form.kind === 'file' && !form.path.trim()) return ['工作区相对路径'];
  if (form.kind === 'url' && !form.url.trim()) return ['公开网址'];
  return [];
}

function missingResilience(form: AutomationDraft): string[] {
  const missing: string[] = [];
  const attempts = Number(form.retryMaxAttempts);
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 5) missing.push('重试次数');
  const backoffSec = Number(form.retryBackoffSec);
  if (!Number.isFinite(backoffSec) || backoffSec < 0 || backoffSec > 3600) missing.push('重试等待');
  const multiplier = Number(form.retryBackoffMultiplier);
  if (!Number.isFinite(multiplier) || multiplier < 1 || multiplier > 10) missing.push('退避倍率');
  const grace = Number(form.misfireGraceMs);
  if (!Number.isFinite(grace) || grace < 0) missing.push('补跑窗口');
  return missing;
}

export function missingFormFields(form: AutomationDraft): string[] {
  return [...missingBasics(form), ...missingSchedule(form), ...missingTarget(form), ...missingResilience(form)];
}

function buildOnceTrigger(form: AutomationDraft): AutomationTrigger {
  const at = new Date(form.at).getTime();
  if (!Number.isFinite(at)) throw new Error('请选择运行时间');
  return { type: 'once', at };
}

function buildScheduleTrigger(form: AutomationDraft): AutomationTrigger {
  if (!form.time || !form.timeZone.trim()) throw new Error('请填写运行时间和时区');
  return {
    type: 'schedule',
    recurrence: form.recurrence,
    time: form.time,
    timeZone: form.timeZone.trim(),
    ...(form.recurrence === 'weekly' ? { dayOfWeek: Number(form.dayOfWeek) } : {}),
    ...(form.recurrence === 'monthly' ? { dayOfMonth: Number(form.dayOfMonth) } : {}),
  };
}

function buildTargetTrigger(form: AutomationDraft): AutomationTrigger {
  if (form.kind === 'file') {
    if (!form.path.trim()) throw new Error('请填写工作区内的相对文件路径');
    return { type: 'file', path: form.path.trim() };
  }
  if (!form.url.trim()) throw new Error('请填写要监控的公开网址');
  return { type: 'url', url: form.url.trim() };
}

export function draftToCreateInput(form: AutomationDraft): AutomationCreateInput {
  const input: AutomationCreateInput = {
    name: form.name.trim(),
    prompt: form.prompt.trim(),
    trigger: buildTrigger(form),
    deliveryPolicy: form.deliveryPolicy,
    retryPolicy: {
      maxAttempts: Number(form.retryMaxAttempts),
      backoffMs: Math.round(Number(form.retryBackoffSec) * 1000),
      backoffMultiplier: Number(form.retryBackoffMultiplier),
    },
    misfireGraceMs: Math.round(Number(form.misfireGraceMs)),
    overlapPolicy: form.overlapPolicy,
  };
  if (!input.name || !input.prompt) throw new Error('请填写名称和要执行的任务');
  return input;
}

export function buildTrigger(form: AutomationDraft): AutomationTrigger {
  if (form.kind === 'manual') return { type: 'manual' };
  if (form.kind === 'once') return buildOnceTrigger(form);
  if (form.kind === 'schedule') return buildScheduleTrigger(form);
  return buildTargetTrigger(form);
}

export function toForm(item: Automation): AutomationDraft {
  const form = emptyDraft();
  form.name = item.name;
  form.prompt = item.prompt;
  form.kind = item.trigger.type;
  form.deliveryPolicy = item.deliveryPolicy ?? 'inherit';
  form.overlapPolicy = item.overlapPolicy ?? 'skip';
  if (item.retryPolicy) {
    form.retryMaxAttempts = String(item.retryPolicy.maxAttempts);
    form.retryBackoffSec = String(Math.max(0, Math.round(item.retryPolicy.backoffMs / 1000)));
    form.retryBackoffMultiplier = String(item.retryPolicy.backoffMultiplier);
  }
  if (Number.isFinite(item.misfireGraceMs)) form.misfireGraceMs = String(item.misfireGraceMs);
  if (item.trigger.type === 'once') {
    const value = new Date(item.trigger.at);
    form.at = new Date(item.trigger.at - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  } else if (item.trigger.type === 'schedule') {
    form.recurrence = item.trigger.recurrence;
    form.time = item.trigger.time;
    form.timeZone = item.trigger.timeZone;
    form.dayOfWeek = String(item.trigger.dayOfWeek ?? 1);
    form.dayOfMonth = String(item.trigger.dayOfMonth ?? 1);
  } else if (item.trigger.type === 'file') form.path = item.trigger.path;
  else if (item.trigger.type === 'url') form.url = item.trigger.url;
  return form;
}

function previewOnce(form: AutomationDraft): { ready: boolean; text: string } {
  const timestamp = new Date(form.at).getTime();
  if (!Number.isFinite(timestamp)) return { ready: false, text: '选一个运行时间，值守单才会排上时间。' };
  return { ready: true, text: `单次 · ${formatPreviewTime(timestamp)} · 保存后需确认才会启用` };
}

function previewSchedule(form: AutomationDraft): { ready: boolean; text: string } {
  if (!form.time || !form.timeZone.trim()) return { ready: false, text: '填好周期和时间后，这里会显示值守方式。' };
  const trigger = buildTrigger(form);
  if (trigger.type !== 'schedule') return { ready: false, text: '填好触发条件后，这里会显示值守方式。' };
  return { ready: true, text: `${triggerSummary(trigger)} · 确认后开始计时` };
}

function previewTarget(form: AutomationDraft): { ready: boolean; text: string } {
  if (form.kind === 'file') {
    if (!form.path.trim()) return { ready: false, text: '填写工作区相对路径后，这里会显示监听目标。' };
    return { ready: true, text: `监听工作区文件：${form.path.trim()} · 确认后生效` };
  }
  if (!form.url.trim()) return { ready: false, text: '填写公开网址后，这里会显示监听目标。' };
  return { ready: true, text: `监听网址：${form.url.trim()} · 确认后生效` };
}

export function triggerPreview(form: AutomationDraft): { ready: boolean; text: string } {
  if (form.kind === 'manual') return { ready: true, text: '手动运行 · 保存后在时刻表点「立即运行」' };
  if (form.kind === 'once') return previewOnce(form);
  if (form.kind === 'schedule') return previewSchedule(form);
  return previewTarget(form);
}
