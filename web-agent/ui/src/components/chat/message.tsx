import { memo, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { ChatMessage } from '../../types';
import { MessageView, StoppedMarker, type MessageViewProps } from './MessageView';
import { AGENT_NAME, money } from '../../voice';
import type { ChatPart, ChatRun } from '../../chat/model';
import Markdown from '../Markdown';
import {
  Zap as IconBolt,
  Check as IconCheck,
  Coins as IconCoin,
  Copy as IconCopy,
  RefreshCw as IconRefresh,
  CornerUpLeft as IconReturn,
  Trash2 as IconTrash,
  TriangleAlert as IconWarn,
} from 'lucide-react';
import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Message, MessageContent, MessageFooter, MessageHeader } from '@/components/ui/message';
import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Spinner } from '@/components/ui/spinner';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import { cn } from '@/lib/utils';
import { ActivityLog } from './ActivityLog';
import AssistantAvatar from './AssistantAvatar';

function MessageMenu({
  message,
  children,
  canResend,
  onResend,
  onQuote,
  onRemove,
}: {
  message: ChatMessage;
  children: React.ReactNode;
  canResend: boolean;
  onResend: (text: string, requestKey?: string) => void;
  onQuote?: (message: ChatMessage) => void;
  onRemove?: (id: string) => void;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        data-slot="bubble-content"
        className="select-text"
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || (event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            event.currentTarget.dispatchEvent(
              new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }),
            );
          }
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent data-testid="bubble-menu" aria-label="消息操作">
        <ContextMenuGroup>
          <ContextMenuItem
            data-testid="menu-copy"
            onSelect={() => {
              void navigator.clipboard.writeText(message.content).catch(() => toast.error('复制失败，请重试'));
            }}
          >
            <IconCopy />
            复制
          </ContextMenuItem>
          {message.role === 'user' ? (
            canResend && (
              <ContextMenuItem data-testid="menu-resend" onSelect={() => onResend(message.content)}>
                <IconRefresh />
                重新发送
              </ContextMenuItem>
            )
          ) : (
            <ContextMenuItem data-testid="menu-quote" onSelect={() => onQuote?.(message)}>
              <IconReturn />
              引用
            </ContextMenuItem>
          )}
        </ContextMenuGroup>
        <ContextMenuSeparator />
        <ContextMenuGroup>
          <ContextMenuItem
            variant="destructive"
            data-testid="menu-remove"
            title="仅从当前视图移除（服务端记录保留）"
            onSelect={() => onRemove?.(message.id)}
          >
            <IconTrash size={13} />
            删除
          </ContextMenuItem>
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      title={copied ? '已复制' : '复制回复'}
      aria-label={copied ? '已复制' : '复制回复'}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1200);
        } catch {
          toast.error('复制失败，请重试');
        }
      }}
    >
      {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
    </Button>
  );
}

function MessageContentText({ text }: { text: string }) {
  return <Markdown text={text} />;
}

function VerificationPart({ part }: { part: Extract<ChatPart, { kind: 'verification' }> }) {
  const verification = part.verification;
  return (
    <Trace data-testid="verification" data-state={verification.status} className="chat-verify">
      <TraceCollapsible defaultOpen={verification.status !== 'verified'}>
        <TraceCollapsibleTrigger>
          <TraceLine status={verification.status === 'verified' ? undefined : 'error'}>
            <TraceIcon>{verification.status === 'verified' ? <IconCheck /> : <IconWarn />}</TraceIcon>
            <TraceTitle>
              {verification.status === 'verified' ? '验收通过' : verification.status === 'partial' ? '部分完成' : '验收未通过'}
            </TraceTitle>
            <TraceDescription>
              {verification.checks.filter((check) => check.ok).length}/{verification.checks.length}
            </TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace>
            {verification.checks.map((check, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 验收条件可能重复同名，index 同时用于定位 evidence
              <TraceLine key={index} status={check.ok ? undefined : 'error'}>
                <TraceIcon>{check.ok ? <IconCheck size={13} /> : <IconWarn size={13} />}</TraceIcon>
                <TraceTitle>{check.reason ?? '验收条件'}</TraceTitle>
                {verification.evidence[index]?.traceStepId && (
                  <TraceDescription className="font-mono">
                    <code title="对应 Trace 步骤">#{verification.evidence[index]?.traceStepId?.slice(0, 8)}</code>
                  </TraceDescription>
                )}
              </TraceLine>
            ))}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function FailurePart({
  part,
  retryText,
  canResend,
  onResend,
}: {
  part: Extract<ChatPart, { kind: 'failure' }>;
  retryText?: string;
  canResend: boolean;
  onResend: (text: string, requestKey?: string) => void;
}) {
  return (
    <Alert variant="destructive" role="status" data-testid="message-failure" title={part.raw}>
      <IconWarn />
      <AlertTitle>{part.text}</AlertTitle>
      {canResend && part.retryable && retryText?.trim() && (
        <AlertAction>
          <Button variant="outline" size="xs" onClick={() => onResend(retryText, part.requestKey)}>
            再试一次
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}

export function UserMessage({
  message,
  canResend,
  onResend,
  onQuote,
  onRemove,
}: {
  message: ChatMessage;
  canResend: boolean;
  onResend: (text: string, requestKey?: string) => void;
  onQuote?: (message: ChatMessage) => void;
  onRemove?: (id: string) => void;
}) {
  return (
    <Message align="end" className="chat-user-turn">
      <MessageContent className="min-w-0 items-end">
        <Bubble align="end" variant="secondary" className="chat-user-bubble max-w-[86%] sm:max-w-[82%]">
          <MessageMenu message={message} canResend={canResend} onResend={onResend} onQuote={onQuote} onRemove={onRemove}>
            <BubbleContent data-testid="msg-bubble-user" tabIndex={0} aria-label="你发送的消息，按 Enter 打开操作菜单">
              {message.images && message.images.length > 0 && (
                <div data-testid="msg-user-images" className="mb-1.5 flex flex-wrap gap-1.5">
                  {message.images.map((url, index) => (
                    <img
                      // biome-ignore lint/suspicious/noArrayIndexKey: 历史消息图片没有独立 id，顺序与内容摘要共同定位
                      key={`${index}-${url.slice(-12)}`}
                      src={url}
                      alt={`消息图片 ${index + 1}`}
                      className="max-h-48 max-w-full rounded-lg border border-border/60 object-contain"
                      loading="lazy"
                    />
                  ))}
                </div>
              )}
              <span className="whitespace-pre-wrap">{message.content}</span>
            </BubbleContent>
          </MessageMenu>
        </Bubble>
        {canResend && (
          <MessageFooter className="justify-end opacity-100 transition-opacity sm:opacity-0 sm:group-hover/message:opacity-100 sm:group-focus-within/message:opacity-100 motion-reduce:transition-none">
            <Button variant="ghost" size="icon-xs" title="重试这条消息" aria-label="重试这条消息" onClick={() => onResend(message.content)}>
              <IconRefresh size={12} />
            </Button>
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  );
}

function AssistantFooter({ run, text }: { run: ChatRun; text?: string }) {
  return (
    <MessageFooter className="gap-2 opacity-100 transition-opacity sm:opacity-0 sm:group-hover/message:opacity-100 sm:group-focus-within/message:opacity-100 motion-reduce:transition-none">
      {run.message.usage && (
        <span
          className="inline-flex items-center gap-1"
          title={`输入 ${run.message.usage.input} tokens · 输出 ${run.message.usage.output} tokens · 花费 ${money(run.message.cost ?? 0)}`}
        >
          <IconCoin size={11} />
          {money(run.message.cost ?? 0)}
        </span>
      )}
      {text && <CopyButton text={text} />}
    </MessageFooter>
  );
}

export const AssistantRun = memo(function AssistantRun({
  run,
  retryText,
  canResend,
  onResend,
  modelTag,
  squad,
  patted,
  onPat,
  onQuote,
  onRemove,
  onViewAction,
}: {
  run: ChatRun;
  retryText?: string;
  canResend: boolean;
  onResend: (text: string, requestKey?: string) => void;
  modelTag: string;
  squad?: { total: number; done: number; failed: number; running: Record<string, string> };
  patted?: boolean;
  onPat?: () => void;
  onQuote?: (message: ChatMessage) => void;
  onRemove?: (id: string) => void;
  onViewAction?: MessageViewProps['onAction'];
}) {
  const text = run.parts.find((part): part is Extract<ChatPart, { kind: 'text' }> => part.kind === 'text');
  const status = run.parts.find((part): part is Extract<ChatPart, { kind: 'status' }> => part.kind === 'status');
  const hasTraceActivity = run.parts.some((part) => part.kind === 'reasoning' || part.kind === 'narration' || part.kind === 'tool');
  const stopped = run.parts.find((part): part is Extract<ChatPart, { kind: 'stopped' }> => part.kind === 'stopped');
  const failure = run.parts.find((part): part is Extract<ChatPart, { kind: 'failure' }> => part.kind === 'failure');
  const verification = run.parts.find((part): part is Extract<ChatPart, { kind: 'verification' }> => part.kind === 'verification');

  return (
    <Message align="start" className={cn('chat-assistant-turn min-w-0')}>
      <AssistantAvatar patted={patted} onPat={onPat} />
      <MessageContent className="min-w-0">
        <MessageHeader className="chat-assistant-head gap-2">
          <span className="chat-assistant-name text-[13px] font-medium text-foreground">{AGENT_NAME}</span>
          <span className="chat-model-tag inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground">
            {modelTag || 'AI'}
          </span>
          {!run.streaming && run.cached && (
            <span className="inline-flex items-center gap-0.5 text-[11px] font-normal text-muted-foreground">
              <IconBolt size={11} />
              秒回
            </span>
          )}
        </MessageHeader>

        <ActivityLog
          parts={run.parts}
          streaming={run.streaming}
          hasFinalText={!!text}
          verificationStatus={verification?.verification.status}
          squad={squad}
        />

        {verification && <VerificationPart part={verification} />}

        {text ? (
          <Bubble variant="ghost" className="w-full">
            <MessageMenu message={run.message} canResend={canResend} onResend={onResend} onQuote={onQuote} onRemove={onRemove}>
              <BubbleContent
                data-testid="msg-bubble-assistant"
                tabIndex={0}
                aria-label={`${AGENT_NAME}的消息，按 Enter 打开操作菜单`}
                className="chat-assistant-body w-full outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
              >
                <MessageContentText text={text.text} />
              </BubbleContent>
            </MessageMenu>
          </Bubble>
        ) : status && !hasTraceActivity ? (
          <Trace role="status">
            <TraceLine status="running">
              <TraceIcon>
                <Spinner />
              </TraceIcon>
              <TraceTitle>{status.text}</TraceTitle>
            </TraceLine>
          </Trace>
        ) : null}

        <MessageView payload={run.message.view} onAction={onViewAction} />

        {stopped && <StoppedMarker />}
        {failure && <FailurePart part={failure} retryText={retryText} canResend={canResend} onResend={onResend} />}

        {!run.streaming && (text || run.message.usage) && <AssistantFooter run={run} text={text?.text} />}
      </MessageContent>
    </Message>
  );
});

export { MemberSpeech } from './ActivityLog';
