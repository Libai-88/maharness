import { useState } from 'react';
import { CircleHelp, KeyRound } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { CardActionInput, CardViewWire } from '../../cards-api';
import type { CardOptionWire } from '../../generated/contracts';

interface Props {
  cards: CardViewWire[];
  nowTick: number;
  onRespond: (card: CardViewWire, action: CardActionInput) => Promise<void>;
}

interface FooterProps {
  pending: boolean;
  error: string;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: () => void;
}

function cardErrorMessage(error: unknown): string {
  const detail = error as { code?: string; message?: string } | undefined;
  if (detail?.code === 'CARD_EXPIRED') return '这张卡片已过期，请让助手重新发起。';
  if (detail?.code === 'CARD_ALREADY_ANSWERED' || detail?.code === 'CARD_CANCELLED') return '这张卡片已处理或取消，不能再次提交。';
  if (detail?.code === 'SECRET_VAULT_UNAVAILABLE') return '本机加密保管库尚未就绪（缺少主密钥），密钥没有保存。';
  if (detail?.code === 'CARD_TOKEN_INVALID' || detail?.code === 'CARD_TOKEN_REQUIRED')
    return '卡片凭据已失效，正在重新获取列表，请稍后重试。';
  return detail?.message ? String(detail.message) : '提交失败，请稍后重试';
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

function CardFooter({ pending, error, submitLabel, onCancel, onSubmit }: FooterProps) {
  return (
    <>
      {error && <p className="mt-2 text-[11px] text-destructive">{error}</p>}
      <div className="mt-2.5 flex items-center justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onCancel}>
          取消
        </Button>
        <Button type="button" size="sm" disabled={pending} onClick={onSubmit}>
          {pending && <Spinner data-icon="inline-start" />}
          {submitLabel}
        </Button>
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
      className="mt-2 w-full resize-y rounded-xl border border-border/80 bg-background/60 px-3 py-2 text-xs outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/30"
    />
  );
}

function SecretInput({
  inputId,
  value,
  disabled,
  onChange,
}: {
  inputId: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <>
      <label htmlFor={inputId} className="mt-2.5 block text-[11px] font-medium text-muted-foreground">
        密钥值（只写入本机加密保管库，不会进入聊天、数据库或模型上下文）
      </label>
      <input
        id={inputId}
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        placeholder="粘贴或输入密钥"
        className="mt-1.5 w-full rounded-xl border border-border/80 bg-background/60 px-3 py-2 font-mono text-xs outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/30"
      />
    </>
  );
}

function QuestionCard({ card, nowTick, onRespond }: { card: CardViewWire; nowTick: number; onRespond: Props['onRespond'] }) {
  const allowFreeText = card.payload.allowFreeText !== false;
  const [selectedId, setSelectedId] = useState('');
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const run = async (action: CardActionInput) => {
    setPending(true);
    setError('');
    try {
      await onRespond(card, action);
    } catch (reason) {
      setError(cardErrorMessage(reason));
      setPending(false);
    }
  };
  const submit = () => {
    const trimmed = text.trim();
    if (!selectedId && !trimmed) {
      setError('请选择一个选项或填写回答');
      return;
    }
    void run({ answer: { ...(selectedId ? { optionId: selectedId } : {}), ...(trimmed ? { text: trimmed } : {}) } });
  };

  return (
    <div data-testid="card-question" className="rounded-2xl border border-border/80 bg-card p-3.5 shadow-[var(--shadow-2xs)]">
      <div className="flex items-start gap-2">
        <CircleHelp className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <CardHeader card={card} nowTick={nowTick} />
          <QuestionOptions options={questionOptions(card)} selectedId={selectedId} onSelect={setSelectedId} />
          {allowFreeText && <QuestionTextArea value={text} onChange={setText} />}
          <CardFooter
            pending={pending}
            error={error}
            submitLabel="提交回答"
            onCancel={() => void run({ action: 'cancel' })}
            onSubmit={submit}
          />
        </div>
      </div>
    </div>
  );
}

function SecretCard({ card, nowTick, onRespond }: { card: CardViewWire; nowTick: number; onRespond: Props['onRespond'] }) {
  const inputId = `card-secret-${card.id}`;
  const secretRef = typeof card.payload.secretRef === 'string' ? card.payload.secretRef : '';
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const run = async (action: CardActionInput) => {
    setPending(true);
    setError('');
    try {
      await onRespond(card, action);
      setValue('');
    } catch (reason) {
      setError(cardErrorMessage(reason));
      setPending(false);
    }
  };
  const submit = () => {
    if (!value.trim()) {
      setError('请输入密钥内容');
      return;
    }
    void run({ value });
  };

  return (
    <div data-testid="card-secret" className="rounded-2xl border border-border/80 bg-card p-3.5 shadow-[var(--shadow-2xs)]">
      <div className="flex items-start gap-2">
        <KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <CardHeader card={card} nowTick={nowTick} />
          {secretRef && (
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              将保存为 <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">{secretRef}</code>
            </p>
          )}
          <SecretInput inputId={inputId} value={value} disabled={pending} onChange={setValue} />
          <CardFooter
            pending={pending}
            error={error}
            submitLabel="安全保存"
            onCancel={() => {
              setValue('');
              void run({ action: 'cancel' });
            }}
            onSubmit={submit}
          />
        </div>
      </div>
    </div>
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
