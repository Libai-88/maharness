import { useId, useState } from 'react';
import { CircleCheck, CircleX, Info, TriangleAlert } from 'lucide-react';
import { cn } from 'cn';
import { Button as UIButton } from '@/components/ui/button';
import { useViewAction } from '../actions';
import { num, oneOf, records, strings, text } from './props';
import type { GenUiComponent } from './types';

export const Button: GenUiComponent = ({ props }) => {
  const label = text(props.label, '继续');
  const actionId = text(props.action);
  const variant = oneOf(props.variant, ['primary', 'secondary', 'ghost'] as const, 'primary');
  const { actions, run } = useViewAction();
  const action = actions.find((item) => item.id === actionId);
  return (
    <UIButton
      type="button"
      size="sm"
      variant={variant === 'primary' ? 'default' : variant === 'secondary' ? 'secondary' : 'ghost'}
      disabled={!action}
      title={action ? undefined : '动作不可用'}
      onClick={() => action && run(action)}
    >
      {label}
    </UIButton>
  );
};

interface FormField {
  name: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'radio' | 'range';
  options: string[];
  value: string | number;
  placeholder: string;
  min: number;
  max: number;
  step: number;
}

function readFields(value: unknown): FormField[] {
  return records(value)
    .map((field): FormField => {
      const type = oneOf(field.type, ['text', 'textarea', 'select', 'radio', 'range'] as const, 'text');
      const options = strings(field.options);
      const rawValue = field.value;
      const fallback = type === 'range' ? num(rawValue, 0) : text(rawValue, options[0] ?? '');
      return {
        name: text(field.name),
        label: text(field.label ?? field.name),
        type,
        options,
        value: fallback,
        placeholder: text(field.placeholder),
        min: num(field.min, 0),
        max: num(field.max, 100),
        step: num(field.step, 1),
      };
    })
    .filter((field) => field.name.trim());
}

export const Form: GenUiComponent = ({ props }) => {
  const fields = readFields(props.fields);
  const submitLabel = text(props.submitLabel, '提交');
  const actionId = text(props.action);
  const hint = text(props.hint);
  const { actions, run } = useViewAction();
  const action = actions.find((item) => item.id === actionId && item.kind === 'prompt');
  const [values, setValues] = useState<Record<string, string | number>>(() =>
    Object.fromEntries(fields.map((field) => [field.name, field.value])),
  );
  if (!action || fields.length === 0 || new Set(fields.map((field) => field.name)).size !== fields.length) {
    return <p className="text-sm text-muted-foreground">表单不可提交。请在聊天中补充信息。</p>;
  }
  const update = (name: string, value: string | number) => setValues((current) => ({ ...current, [name]: value }));
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        run(action, values);
      }}
    >
      {fields.map((field) => (
        <FormFieldRow
          key={field.name}
          field={field}
          value={values[field.name] ?? field.value}
          onChange={(value) => update(field.name, value)}
        />
      ))}
      <div className="flex flex-wrap items-center gap-2.5">
        <UIButton type="submit" size="sm">
          {submitLabel}
        </UIButton>
        {hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
      </div>
    </form>
  );
};

type FieldProps = { field: FormField; value: string | number; onChange: (value: string | number) => void };

function FormFieldRow({ field, value, onChange }: FieldProps) {
  const id = useId();
  return (
    <div key={field.name} className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-foreground/80">
        {field.label || field.name}
      </label>
      <FieldControl field={field} value={value} id={id} onChange={onChange} />
    </div>
  );
}

function FieldControl({ field, value, id, onChange }: FieldProps & { id: string }) {
  if (field.type === 'radio') return <RadioField field={field} value={value} id={id} onChange={onChange} />;
  return field.type === 'textarea' ? (
    <textarea
      id={id}
      value={String(value)}
      placeholder={field.placeholder}
      onChange={(event) => onChange(event.target.value)}
      className="min-h-20 rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
    />
  ) : field.type === 'select' ? (
    <select
      id={id}
      value={String(value)}
      onChange={(event) => onChange(event.target.value)}
      className="h-9 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
    >
      {field.options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  ) : field.type === 'range' ? (
    <div className="flex items-center gap-3">
      <input
        id={id}
        type="range"
        min={field.min}
        max={field.max}
        step={field.step}
        value={Number(value)}
        onChange={(event) => onChange(Number(event.target.value))}
        className="h-1.5 flex-1 accent-[var(--brand-moss)]"
      />
      <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">{Number(value)}</span>
    </div>
  ) : (
    <input
      id={id}
      type="text"
      value={String(value)}
      placeholder={field.placeholder}
      onChange={(event) => onChange(event.target.value)}
      className="h-9 rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
    />
  );
}

function RadioField({ field, value, id, onChange }: FieldProps & { id: string }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      {field.options.map((option) => (
        <label key={option} className="flex items-center gap-1.5 text-sm text-foreground/85">
          <input
            type="radio"
            name={id}
            value={option}
            checked={String(value) === option}
            onChange={() => onChange(option)}
            className="size-3.5 accent-[var(--brand-moss)]"
          />
          {option}
        </label>
      ))}
    </div>
  );
}

const calloutTone = {
  info: { icon: Info, className: 'border-border/70 bg-muted/35 text-foreground/90' },
  warn: {
    icon: TriangleAlert,
    className:
      'border-[color-mix(in_oklab,var(--brand-gold)_35%,var(--border))] bg-[color-mix(in_oklab,var(--brand-gold)_8%,transparent)] text-foreground/90',
  },
  success: {
    icon: CircleCheck,
    className:
      'border-[color-mix(in_oklab,var(--brand-moss)_32%,var(--border))] bg-[color-mix(in_oklab,var(--brand-moss)_8%,transparent)] text-foreground/90',
  },
  danger: { icon: CircleX, className: 'border-destructive/30 bg-destructive/5 text-foreground/90' },
} as const;

export const Callout: GenUiComponent = ({ props }) => {
  const title = text(props.title);
  const body = text(props.body);
  const tone = oneOf(props.tone, ['info', 'warn', 'success', 'danger'] as const, 'info');
  const config = calloutTone[tone];
  const Icon = config.icon;
  return (
    <div className={cn('flex min-w-0 items-start gap-2.5 rounded-xl border px-3 py-2.5', config.className)} role="note">
      <Icon className="mt-0.5 size-4 shrink-0 opacity-75" aria-hidden="true" />
      <div className="min-w-0">
        {title ? <div className="text-xs font-medium text-foreground/90">{title}</div> : null}
        {body ? <div className={cn('text-xs leading-relaxed text-muted-foreground', title && 'mt-0.5')}>{body}</div> : null}
      </div>
    </div>
  );
};
