// ui/src/components/settings/local-engines/local-engine-form.ts —— 本地引擎表单状态与提交转换。
import type { LocalEngineConfigWire, LocalEngineWire } from '../../../generated/contracts';

export interface LocalEngineFormState {
  id: string;
  displayName: string;
  command: string;
  argsText: string;
  timeoutMs: string;
  maxConcurrency: string;
  minIntervalMs: string;
  rateLimitCooldownMs: string;
  maxQueue: string;
  enabled: boolean;
  allowWrite: boolean;
  sessionResume: boolean;
}

export interface LocalEngineEditing {
  originalId?: string;
  title: string;
  form: LocalEngineFormState;
}

export function emptyEngineForm(): LocalEngineFormState {
  return {
    id: '',
    displayName: '',
    command: '',
    argsText: '',
    timeoutMs: '120000',
    maxConcurrency: '2',
    minIntervalMs: '500',
    rateLimitCooldownMs: '60000',
    maxQueue: '8',
    enabled: true,
    allowWrite: false,
    sessionResume: false,
  };
}

export function formFromEngine(engine: LocalEngineWire): LocalEngineFormState {
  return {
    id: engine.id,
    displayName: engine.displayName,
    command: engine.command,
    argsText: engine.args.join('\n'),
    timeoutMs: String(engine.timeoutMs),
    maxConcurrency: String(engine.maxConcurrency),
    minIntervalMs: String(engine.minIntervalMs),
    rateLimitCooldownMs: String(engine.rateLimitCooldownMs),
    maxQueue: String(engine.maxQueue),
    enabled: engine.enabled,
    allowWrite: engine.allowWrite,
    sessionResume: engine.sessionResume,
  };
}

export function toEngineConfig(engine: LocalEngineWire): LocalEngineConfigWire {
  return {
    id: engine.id,
    displayName: engine.displayName,
    enabled: engine.enabled,
    allowWrite: engine.allowWrite,
    command: engine.command,
    args: [...engine.args],
    timeoutMs: engine.timeoutMs,
    maxConcurrency: engine.maxConcurrency,
    minIntervalMs: engine.minIntervalMs,
    rateLimitCooldownMs: engine.rateLimitCooldownMs,
    maxQueue: engine.maxQueue,
    sessionResume: engine.sessionResume,
  };
}

function readInt(value: string, label: string, fallback: number, min: number, max: number): number {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric)) throw new Error(`${label}必须是数字`);
  return Math.max(min, Math.min(max, Math.floor(numeric)));
}

export function configFromForm(form: LocalEngineFormState): LocalEngineConfigWire {
  const id = form.id.trim();
  if (!id) throw new Error('请填写引擎标识');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new Error('引擎标识须以字母或数字开头，可包含 . _ -');
  const command = form.command.trim();
  if (!command) throw new Error('请填写启动命令');
  if (/[\r\n\0]/.test(command)) throw new Error('启动命令不能包含换行或空字符');
  return {
    id,
    displayName: form.displayName.trim() || id,
    enabled: form.enabled,
    allowWrite: form.allowWrite,
    command,
    args: form.argsText.split(/\r?\n/).filter((line) => line.length > 0),
    timeoutMs: readInt(form.timeoutMs, '超时时间', 120_000, 1_000, 600_000),
    maxConcurrency: readInt(form.maxConcurrency, '最大并发', 2, 1, 8),
    minIntervalMs: readInt(form.minIntervalMs, '启动间隔', 500, 0, 60_000),
    rateLimitCooldownMs: readInt(form.rateLimitCooldownMs, '限流冷却', 60_000, 0, 600_000),
    maxQueue: readInt(form.maxQueue, '排队上限', 8, 0, 64),
    sessionResume: form.sessionResume,
  };
}
