import { useRef, useState, type ReactNode } from 'react';
import { CircleHelp, Eye, EyeOff, KeyRound } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { CardActionInput, CardViewWire } from '../../cards-api';
import type { CardOptionWire } from '../../generated/contracts';
import { handleOptionArrowKeys, useCardAction, useCardFocus } from './card-focus';

interface Props {
  cards: CardViewWire[];
  nowTick: number;
  onRespond: (card: CardViewWire, action: CardActionInput) => Promise<void>;
}

interface FooterProps {
  pending: boolean;
  error: string;
  submitLabel: string;
  hint: string;
  submitShortcut: string;
  onCancel: () => void;
  onSubmit: () => void;
}

function remainingLabel(expiresAt: number, nowTick: number): string {
  const remain = expiresAt - nowTick;
  if (remain <= 0) return '已过期';
  return `还剩 ${Math.ceil(remain / 60_000)} 分钟`;
}

function questionOptions(card: CardViewWire): CardOptionWire[] {
  const raw = card.payload.options;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is CardOptionWire =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as CardOptionWire).id === 'string' &&
      typeof (item as CardOptionWire).label === 'string',
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-border/70 bg-muted px-1 py-0.5 font-mono text-[9px] leading-none">{children}</kbd>;
}

function CardHeader({ card, nowTick }: { card: CardViewWire; nowTick: number }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="text-sm font-medium leading-snug">{card.title}</p>
        {card.body && <p className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{card.body}</p>}
      </div>
      <Badge variant="secondary" className="shrink-0 font-normal">
        {remainingLabel(card.expiresAt, nowTick)}
      </Badge>
    </div>
  );
}

function CardFooter({ pending, error, submitLabel, hint, submitShortcut, onCancel, onSubmit }: FooterProps) {
  return (
    <>
      {error && (
        <p role="alert" className="mt-2 text-[11px] text-destructive">
          {error}
        </p>
      )}
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <p className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
          <Kbd>{hint}</Kbd>
          <Kbd>Esc</Kbd>
          <span>取消</span>
        </p>
        <div className="flex items-center gap-1.5">
          <Button type="button" variant="ghost" size="sm" disabled={pending} aria-keyshortcuts="Escape" onClick={onCancel}>
            取消
          </Button>
          <Button type="button" size="sm" disabled={pending} aria-keyshortcuts={submitShortcut} onClick={onSubmit}>
            {pending && <Spinner data-icon="inline-start" />}
            {submitLabel}
          </Button>
        </div>
      </div>
    </>
  );
}

function QuestionOptions({
  options,
  selectedId,
  onSelect,
}: {
  options: CardOptionWire[];
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  if (!options.length) return null;
  return (
    <div className="mt-2.5 flex flex-col gap-1.5">
      {options.map((option) => {
        const selected = selectedId === option.id;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={selected}
            aria-keyshortcuts="Enter Space"
            onKeyDown={handleOptionArrowKeys}
            onClick={() => onSelect(selected ? '' : option.id)}
            className={`w-full rounded-xl border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 ${
              selected ? 'border-primary bg-primary/10 text-foreground' : 'border-border/80 bg-background/60 hover:border-primary/50'
            }`}
          >
            <span className="block text-xs font-medium">{option.label}</span>
            {option.description && <span className="mt-0.5 block text-[11px] text-muted-foreground">{option.description}</span>}
          </button>
        );
      })}
    </div>
  );
}

function QuestionTextArea({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <textarea
      value={value}
      onChange={(event) => onChange(event.target.value)}
      rows={2}
      maxLength={2000}
      placeholder="或者直接写下你的回答…"
      aria-label="自由回答"
      aria-keyshortcuts="Control+Enter Meta+Enter"
      className="mt-2 w-full resize-y rounded-xl border border-border/80 bg-background/60 px-3 py-2 text-xs outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/30"
    />
  );
}

function SecretInput({
  inputId,
  value,
  disabled,
  showValue,
  onChange,
  onToggle,
}: {
  inputId: string;
  value: string;
  disabled: boolean;
  showValue: boolean;
  onChange: (value: string) => void;
  onToggle: () => void;
}) {
  return (
    <>
      <label htmlFor={inputId} className="mt-2.5 block text-[11px] font-medium text-muted-foreground">
        密钥值（只写入本机加密保管库，不会进入聊天、数据库或模型上下文）
      </label>
      <div className="relative mt-1.5">
        <input
          id={inputId}
          type={showValue ? 'text' : 'password'}
          autoComplete="new-password"
          spellCheck={false}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          placeholder="粘贴或输入密钥"
          aria-keyshortcuts="Enter Control+Enter Meta+Enter"
          className="w-full rounded-xl border border-border/80 bg-background/60 py-2 pr-10 pl-3 font-mono text-xs outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/30"
        />
        <button
          type="button"
          aria-label={showValue ? '隐藏密钥' : '显示密钥'}
          aria-pressed={showValue}
          aria-controls={inputId}
          disabled={disabled}
          onClick={onToggle}
          className="absolute top-1/2 right-1 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:opacity-50"
        >
          {showValue ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
        </button>
      </div>
    </>
  );
}

function cardKeyIntent(event: React.KeyboardEvent<HTMLElement>): 'cancel' | 'submit' | 'input-enter' | null {
  if (event.nativeEvent.isComposing) return null;
  if (event.key === 'Escape') return 'cancel';
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') return 'submit';
  if (event.key === 'Enter' && event.target instanceof HTMLInputElement) return 'input-enter';
  return null;
}

function QuestionCard({ card, nowTick, onRespond }: { card: CardViewWire; nowTick: number; onRespond: Props['onRespond'] }) {
  const allowFreeText = card.payload.allowFreeText !== false;
  const [selectedId, setSelectedId] = useState('');
  const [text, setText] = useState('');
  const { pending, error, run, setError } = useCardAction(card, onRespond);
  const rootRef = useRef<HTMLFieldSetElement>(null);
  useCardFocus(rootRef);
  const submit = () => {
    const trimmed = text.trim();
    if (!selectedId && !trimmed) return setError('请选择一个选项或填写回答');
    void run({ answer: { ...(selectedId ? { optionId: selectedId } : {}), ...(trimmed ? { text: trimmed } : {}) } });
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLFieldSetElement>) => {
    const intent = cardKeyIntent(event);
    if (!intent) return;
    event.preventDefault();
    if (pending) return;
    if (intent === 'cancel') void run({ action: 'cancel' });
    else if (intent === 'submit') submit();
  };
  return (
    <fieldset
      ref={rootRef}
      aria-label={card.title}
      aria-keyshortcuts="Escape Control+Enter Meta+Enter"
      data-testid="card-question"
      onKeyDown={onKeyDown}
      className="m-0 min-w-0 rounded-2xl border border-border/80 bg-card p-3.5 shadow-[var(--shadow-2xs)]"
    >
      <div className="flex items-start gap-2">
        <CircleHelp className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <CardHeader card={card} nowTick={nowTick} />
          <QuestionOptions options={questionOptions(card)} selectedId={selectedId} onSelect={setSelectedId} />
          {allowFreeText && <QuestionTextArea value={text} onChange={setText} />}
          <CardFooter
            pending={pending}
            error={error}
            hint="Ctrl/⌘ + Enter"
            submitLabel="提交回答"
            submitShortcut="Control+Enter Meta+Enter"
            onCancel={() => void run({ action: 'cancel' })}
            onSubmit={submit}
          />
        </div>
      </div>
    </fieldset>
  );
}

function useSecretCard(card: CardViewWire, onRespond: Props['onRespond']) {
  const [value, setValue] = useState('');
  const [showValue, setShowValue] = useState(false);
  const { pending, error, run, setError } = useCardAction(card, onRespond);
  const cancel = () => {
    setValue('');
    setShowValue(false);
    void run({ action: 'cancel' });
  };
  const submit = () => {
    if (!value.trim()) return setError('请输入密钥内容');
    void run({ value }, () => {
      setValue('');
      setShowValue(false);
    });
  };
  return { value, setValue, showValue, setShowValue, pending, error, cancel, submit };
}

function SecretCard({ card, nowTick, onRespond }: { card: CardViewWire; nowTick: number; onRespond: Props['onRespond'] }) {
  const inputId = `card-secret-${card.id}`;
  const secretRef = typeof card.payload.secretRef === 'string' ? card.payload.secretRef : '';
  const { value, setValue, showValue, setShowValue, pending, error, cancel, submit } = useSecretCard(card, onRespond);
  const rootRef = useRef<HTMLFieldSetElement>(null);
  useCardFocus(rootRef);
  const onKeyDown = (event: React.KeyboardEvent<HTMLFieldSetElement>) => {
    const intent = cardKeyIntent(event);
    if (!intent) return;
    event.preventDefault();
    if (pending) return;
    if (intent === 'cancel') cancel();
    else submit();
  };
  return (
    <fieldset
      ref={rootRef}
      aria-label={card.title}
      aria-keyshortcuts="Escape Enter Control+Enter Meta+Enter"
      data-testid="card-secret"
      onKeyDown={onKeyDown}
      className="m-0 min-w-0 rounded-2xl border border-border/80 bg-card p-3.5 shadow-[var(--shadow-2xs)]"
    >
      <div className="flex items-start gap-2">
        <KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <CardHeader card={card} nowTick={nowTick} />
          {secretRef && (
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              将保存为 <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">{secretRef}</code>
            </p>
          )}
          <SecretInput
            inputId={inputId}
            value={value}
            disabled={pending}
            showValue={showValue}
            onChange={setValue}
            onToggle={() => setShowValue((shown) => !shown)}
          />
          <CardFooter
            pending={pending}
            error={error}
            hint="Enter / Ctrl+⌘+Enter"
            submitLabel="安全保存"
            submitShortcut="Enter Control+Enter Meta+Enter"
            onCancel={cancel}
            onSubmit={submit}
          />
        </div>
      </div>
    </fieldset>
  );
}

export default function SessionCards({ cards, nowTick, onRespond }: Props) {
  if (!cards.length) return null;
  return (
    <div data-testid="session-cards" className="flex min-w-0 flex-col gap-1.5">
      <p className="flex items-center gap-1.5 text-[11px] font-medium text-state-warning">需要你确认 {cards.length} 项</p>
      <div className="flex min-w-0 flex-col gap-2">
        {cards.map((card) =>
          card.kind === 'secret' ? (
            <SecretCard key={card.id} card={card} nowTick={nowTick} onRespond={onRespond} />
          ) : (
            <QuestionCard key={card.id} card={card} nowTick={nowTick} onRespond={onRespond} />
          ),
        )}
      </div>
    </div>
  );
}
