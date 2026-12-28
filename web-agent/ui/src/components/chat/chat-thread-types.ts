import type { ChatMessage } from '../../types';
import type { ChatTimelineItem } from '../../chat/model';
import type { OutlineEntry } from '../../chat/outline';

export interface ChatThreadProps {
  timeline: ChatTimelineItem[];
  hasModels: boolean;
  hasEarlierMessages?: boolean;
  loadingEarlierMessages?: boolean;
  onLoadEarlierMessages?: () => void;
  onSend: (text: string) => void;
  onDraft?: (text: string) => void;
  canResend: boolean;
  onResend: (text: string, requestKey?: string, images?: string[]) => void;
  modelTag: string;
  squad?: { total: number; done: number; failed: number; running: Record<string, string> };
  pattedId?: string | null;
  onPat: (id: string) => void;
  onQuote: (message: ChatMessage) => void;
  onRemove?: (id: string) => void;
  greet: string;
  streaming: boolean;
  onOpenSettings?: () => void;
  focusMessageId?: string | null;
  jumpRequest?: { anchorId: string; nonce: number } | null;
  outlineEntries?: OutlineEntry[];
  onOutlineActiveChange?: (anchorId: string | null) => void;
}
