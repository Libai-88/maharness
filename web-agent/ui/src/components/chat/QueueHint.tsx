import type { ChatComposerController } from '../../hooks/useChatComposer';

export default function QueueHint({ composer, streaming }: { composer: ChatComposerController; streaming: boolean }) {
  if (!streaming) return null;
  let text: string;
  if (composer.queuedNotice) text = composer.queuedNotice;
  else if (composer.materials.length > 0) text = '本轮运行中仅支持文字补充，附件会保留到下一轮';
  else if (composer.input.trim().startsWith('/')) text = '斜杠命令需等本轮结束后发送';
  else text = '运行中可继续输入并排队补充；附件需等本轮结束后发送';
  return (
    <p data-testid="queue-hint" className="chat-queue-hint min-h-4 px-2 text-[11px] leading-relaxed text-muted-foreground">
      {composer.queuedNotice ? (
        <span role="status" data-testid="queue-notice" className="text-state-success">
          {text}
        </span>
      ) : (
        text
      )}
    </p>
  );
}
