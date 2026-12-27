import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { ChatMessage } from '../../types';

interface Props {
  message: ChatMessage | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (text: string) => Promise<void>;
}

function useEditState(message: ChatMessage | null, onSubmit: (text: string) => Promise<void>, onOpenChange: (open: boolean) => void) {
  const [value, setValue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!message) return;
    setValue(message.content);
    setError(null);
    setSubmitting(false);
  }, [message]);
  const imageCount = message?.images?.length ?? 0;
  const canSubmit = !!message && (value.trim().length > 0 || imageCount > 0) && !submitting;
  async function handleSubmit() {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(value.trim());
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }
  return { value, setValue, submitting, error, imageCount, canSubmit, handleSubmit };
}

/** 用户消息“编辑并重发”：修改内容 → 原消息之前建新分支 → 新分支自动发送修改后的消息。 */
export default function MessageEditDialog({ message, onOpenChange, onSubmit }: Props) {
  const { value, setValue, submitting, error, imageCount, canSubmit, handleSubmit } = useEditState(message, onSubmit, onOpenChange);
  return (
    <Dialog open={!!message} onOpenChange={(open) => !submitting && onOpenChange(open)}>
      <DialogContent data-testid="message-edit-dialog" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>编辑并重发</DialogTitle>
          <DialogDescription>修改后会从这条消息创建新分支并发送，原会话与历史消息保持不变。</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          <Textarea
            aria-label="编辑消息"
            data-testid="message-edit-input"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            rows={6}
            maxLength={20000}
            autoFocus
            disabled={submitting}
          />
          {imageCount > 0 && <p className="text-xs text-muted-foreground">将保留原消息的 {imageCount} 张图片。</p>}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" data-testid="message-edit-submit" disabled={!canSubmit}>
              {submitting ? <Loader2 className="animate-spin" /> : null}
              {submitting ? '正在创建分支…' : '发送并创建分支'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
