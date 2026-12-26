import { useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import type { MemoryFactWire } from '@/generated/contracts';
import type { MemoryFactCreateInput, MemoryFactPatchInput } from '@/memory-api';
import { fromLocalDateTimeInput, toLocalDateTimeInput } from '@/memory-format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

interface Props {
  initial?: MemoryFactWire;
  maxTextLength: number;
  saving: boolean;
  onCancel: () => void;
  onSubmit: (input: MemoryFactCreateInput | MemoryFactPatchInput) => Promise<boolean>;
}

interface TextFieldProps {
  value: string;
  maxTextLength: number;
  onChange: (value: string) => void;
}

interface OptionsProps {
  confidence: string;
  expires: string;
  pinned: boolean;
  onConfidenceChange: (value: string) => void;
  onExpiresChange: (value: string) => void;
  onPinnedChange: (value: boolean) => void;
}

function validateForm(text: string, confidenceText: string, expiresText: string): string | null {
  if (!text.trim()) return '请填写记忆内容';
  const confidence = Number(confidenceText);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return '置信度需在 0 到 1 之间';
  if (expiresText) {
    const expiresAt = fromLocalDateTimeInput(expiresText);
    if (expiresAt === null) return '过期时间格式无效';
    if (expiresAt <= Date.now()) return '过期时间必须晚于当前时间';
  }
  return null;
}

function buildPayload(
  initial: MemoryFactWire | undefined,
  text: string,
  pinned: boolean,
  confidenceText: string,
  expiresText: string,
): MemoryFactCreateInput | MemoryFactPatchInput {
  const confidence = Number(confidenceText);
  const expiresAt = expiresText ? fromLocalDateTimeInput(expiresText) : null;
  const base = { text: text.trim(), pinned, confidence };
  if (expiresAt !== null) return { ...base, expiresAt };
  return initial ? { ...base, expiresAt: null } : base;
}

function FactTextArea({ value, maxTextLength, onChange }: TextFieldProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="memory-fact-text">记忆内容</Label>
      <Textarea
        id="memory-fact-text"
        value={value}
        maxLength={maxTextLength}
        rows={3}
        placeholder="例如：所有实验报告默认使用中文，结论先行。"
        onChange={(event) => onChange(event.target.value)}
      />
      <p className="text-[11px] text-muted-foreground">
        {value.trim().length} / {maxTextLength} 字 · 凭据、私钥与敏感路径会被拒绝保存
      </p>
    </div>
  );
}

function FactOptions({ confidence, expires, pinned, onConfidenceChange, onExpiresChange, onPinnedChange }: OptionsProps) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="memory-fact-confidence">置信度（0–1）</Label>
          <Input
            id="memory-fact-confidence"
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={confidence}
            onChange={(event) => onConfidenceChange(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="memory-fact-expiry">过期时间（可留空）</Label>
          <Input id="memory-fact-expiry" type="datetime-local" value={expires} onChange={(event) => onExpiresChange(event.target.value)} />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Switch id="memory-fact-pinned" checked={pinned} onCheckedChange={onPinnedChange} />
        <Label htmlFor="memory-fact-pinned">置顶（每轮对话优先召回，容量清理时最后淘汰）</Label>
      </div>
    </>
  );
}

/** 新建/编辑长期事实的内联表单；过期时间留空在创建时表示永不过期，在编辑时表示清除过期。 */
export default function MemoryFactForm({ initial, maxTextLength, saving, onCancel, onSubmit }: Props) {
  const [text, setText] = useState(initial?.text ?? '');
  const [pinned, setPinned] = useState(initial?.pinned ?? false);
  const [confidence, setConfidence] = useState(String(initial?.confidence ?? 0.8));
  const [expires, setExpires] = useState(toLocalDateTimeInput(initial?.expiresAt));
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async () => {
    const invalid = validateForm(text, confidence, expires);
    if (invalid) return setProblem(invalid);
    setProblem(null);
    const ok = await onSubmit(buildPayload(initial, text, pinned, confidence, expires));
    if (ok) {
      setText('');
      setPinned(false);
      setConfidence('0.8');
      setExpires('');
    }
  };

  return (
    <form
      data-testid="memory-fact-form"
      className="flex flex-col gap-3 rounded-xl border border-border/70 bg-muted/25 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <FactTextArea value={text} maxTextLength={maxTextLength} onChange={setText} />
      <FactOptions
        confidence={confidence}
        expires={expires}
        pinned={pinned}
        onConfidenceChange={setConfidence}
        onExpiresChange={setExpires}
        onPinnedChange={setPinned}
      />
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? <Loader2 className="animate-spin" /> : <Save />}
          {initial ? '保存修改' : '保存记忆'}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={saving}>
          取消
        </Button>
      </div>
    </form>
  );
}
