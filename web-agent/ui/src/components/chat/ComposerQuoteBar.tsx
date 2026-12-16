import type { ChatComposerController } from '../../hooks/useChatComposer';
import { X as IconClose, CornerUpLeft as IconReturn } from 'lucide-react';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

export default function ComposerQuoteBar({ composer }: { composer: ChatComposerController }) {
  if (!composer.quote) return null;
  return (
    <Alert data-testid="quote-bar">
      <IconReturn />
      <AlertTitle>引用 {composer.quote.author}</AlertTitle>
      <AlertDescription className="line-clamp-2">{composer.quote.text}</AlertDescription>
      <AlertAction>
        <Button data-testid="quote-cancel" variant="ghost" size="icon-xs" aria-label="取消引用" onClick={() => composer.setQuote(null)}>
          <IconClose />
        </Button>
      </AlertAction>
    </Alert>
  );
}
