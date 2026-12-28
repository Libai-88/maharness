// ui/src/components/settings/local-engines/LocalEngineForm.tsx —— 本地引擎新增/编辑表单。
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Notice } from '../../settings-common';
import type { LocalEngineFormState } from './local-engine-form';

interface FormFieldsProps {
  form: LocalEngineFormState;
  busy: boolean;
  patch: (changes: Partial<LocalEngineFormState>) => void;
}

const PROTOCOL_DESCRIPTION =
  'ACP 走 initialize → session/load|new → session/prompt 原生协议，支持流式文本、权限请求与会话取消；请先确认目标 CLI 支持 ACP。';

function ProtocolField({ form, busy, patch }: FormFieldsProps) {
  return (
    <Field>
      <FieldLabel htmlFor="engine-protocol">通信协议</FieldLabel>
      <select
        id="engine-protocol"
        aria-label="通信协议"
        className="h-10 w-full rounded-lg border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
        value={form.protocol}
        disabled={busy}
        onChange={(event) => patch({ protocol: event.target.value === 'acp' ? 'acp' : 'jsonl' })}
      >
        <option value="jsonl">JSONL（单行 JSON 请求/结果）</option>
        <option value="acp">ACP v1（Agent Client Protocol，JSON-RPC stdio 流式会话）</option>
      </select>
      <FieldDescription>{PROTOCOL_DESCRIPTION}</FieldDescription>
    </Field>
  );
}

function BasicFields({ form, busy, patch }: FormFieldsProps) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="engine-display-name">显示名称</FieldLabel>
          <Input
            id="engine-display-name"
            value={form.displayName}
            placeholder="例如 Claude Code"
            disabled={busy}
            onChange={(event) => patch({ displayName: event.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="engine-id">引擎标识</FieldLabel>
          <Input
            id="engine-id"
            value={form.id}
            placeholder="例如 claude-code"
            disabled={busy}
            onChange={(event) => patch({ id: event.target.value })}
          />
        </Field>
      </div>
      <ProtocolField form={form} busy={busy} patch={patch} />
      <Field>
        <FieldLabel htmlFor="engine-command">启动命令</FieldLabel>
        <Input
          id="engine-command"
          value={form.command}
          placeholder="本机可执行文件名或绝对路径，例如 claude"
          disabled={busy}
          onChange={(event) => patch({ command: event.target.value })}
        />
        <FieldDescription>只在本机启动该命令；父进程密钥不会传给子进程。</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="engine-args">启动参数</FieldLabel>
        <Textarea
          id="engine-args"
          rows={3}
          value={form.argsText}
          placeholder={'每行一个参数，例如：\n--output-format\njson'}
          disabled={busy}
          onChange={(event) => patch({ argsText: event.target.value })}
        />
        <FieldDescription>按行传入，不进 shell 解析；留空表示没有参数。</FieldDescription>
      </Field>
    </>
  );
}

function LimitField({
  id,
  label,
  value,
  min,
  max,
  busy,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  min: number;
  max: number;
  busy: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} type="number" min={min} max={max} value={value} disabled={busy} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}

function RetryCostFields({ form, busy, patch }: FormFieldsProps) {
  return (
    <>
      <LimitField
        id="engine-retries"
        label="失败重试次数（0–3）"
        value={form.maxRetries}
        min={0}
        max={3}
        busy={busy}
        onChange={(value) => patch({ maxRetries: value })}
      />
      <Field>
        <FieldLabel htmlFor="engine-cost-cap">单次成本上限（USD，0 不限）</FieldLabel>
        <Input
          id="engine-cost-cap"
          type="number"
          min={0}
          max={1000}
          step="0.01"
          value={form.maxCostUsd}
          disabled={busy}
          onChange={(event) => patch({ maxCostUsd: event.target.value })}
        />
      </Field>
    </>
  );
}

function LimitFields({ form, busy, patch }: FormFieldsProps) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <LimitField
        id="engine-timeout"
        label="单次超时（毫秒）"
        value={form.timeoutMs}
        min={1000}
        max={600000}
        busy={busy}
        onChange={(value) => patch({ timeoutMs: value })}
      />
      <LimitField
        id="engine-concurrency"
        label="最大并发（1–8）"
        value={form.maxConcurrency}
        min={1}
        max={8}
        busy={busy}
        onChange={(value) => patch({ maxConcurrency: value })}
      />
      <LimitField
        id="engine-interval"
        label="启动间隔（毫秒）"
        value={form.minIntervalMs}
        min={0}
        max={60000}
        busy={busy}
        onChange={(value) => patch({ minIntervalMs: value })}
      />
      <LimitField
        id="engine-cooldown"
        label="限流冷却（毫秒）"
        value={form.rateLimitCooldownMs}
        min={0}
        max={600000}
        busy={busy}
        onChange={(value) => patch({ rateLimitCooldownMs: value })}
      />
      <LimitField
        id="engine-queue"
        label="排队上限（0–64）"
        value={form.maxQueue}
        min={0}
        max={64}
        busy={busy}
        onChange={(value) => patch({ maxQueue: value })}
      />
      <RetryCostFields form={form} busy={busy} patch={patch} />
    </div>
  );
}

function ToggleRow({
  id,
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Field orientation="horizontal">
      <div className="flex flex-col gap-1">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldDescription>{description}</FieldDescription>
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </Field>
  );
}

function ToggleFields({ form, busy, patch }: FormFieldsProps) {
  return (
    <>
      <ToggleRow
        id="engine-enabled"
        label="启用此引擎"
        description="启用后 run_external_agent 才可见；默认关闭，不会自动发现本机 CLI。"
        checked={form.enabled}
        disabled={busy}
        onChange={(checked) => patch({ enabled: checked })}
      />
      <ToggleRow
        id="engine-write"
        label="允许写模式"
        description="写任务只在隔离 Git worktree 中运行，并返回待确认 diff/changeId，必须审批后才会应用。"
        checked={form.allowWrite}
        disabled={busy}
        onChange={(checked) => patch({ allowWrite: checked })}
      />
      <ToggleRow
        id="engine-resume"
        label="连续会话"
        description="把上一轮返回的 sessionId 透传给同一工作区的下一轮调用；引擎不支持时会忽略该字段。"
        checked={form.sessionResume}
        disabled={busy}
        onChange={(checked) => patch({ sessionResume: checked })}
      />
    </>
  );
}

export default function LocalEngineForm({
  initial,
  title,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  initial: LocalEngineFormState;
  title: string;
  busy: boolean;
  error: string;
  onSubmit: (form: LocalEngineFormState) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(initial);
  const patch = (changes: Partial<LocalEngineFormState>) => setForm((current) => ({ ...current, ...changes }));
  return (
    <form
      className="rounded-xl border border-border/70 bg-secondary/15 p-4"
      aria-label={title}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(form);
      }}
    >
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{title}</h3>
        <span className="text-xs text-muted-foreground">
          {form.protocol === 'acp' ? 'ACP v1 · JSON-RPC stdio · 本机子进程' : 'JSONL 协议 · 本机子进程'}
        </span>
      </div>
      <FieldGroup className="gap-3">
        <BasicFields form={form} busy={busy} patch={patch} />
        <LimitFields form={form} busy={busy} patch={patch} />
        <ToggleFields form={form} busy={busy} patch={patch} />
        {error && <Notice ok={false}>{error}</Notice>}
      </FieldGroup>
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          取消
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? '保存中…' : '保存引擎'}
        </Button>
      </div>
    </form>
  );
}
