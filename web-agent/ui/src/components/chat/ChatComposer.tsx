import type { ChatComposerController } from '../../hooks/useChatComposer';
import { AnimatePresence, m } from 'motion/react';
import { EASE_SNAPPY } from '../../motion/tokens';
import AttachmentControls from './AttachmentControls';
import { handleComposerDrop, handleComposerPaste } from './composer-events';
import ComposerQuoteBar from './ComposerQuoteBar';
import ComposerTray from './ComposerTray';
import QueueHint from './QueueHint';
import ShortcutHints from './ShortcutHints';
import { lazy, memo, Suspense, useId, useState, type ReactNode } from 'react';
import { money } from '../../voice';
import { Coins as IconCoin, Blocks as IconPlugin, ArrowUp as IconSend, Settings2 as IconSettings } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { AgentModeControl } from './AgentModeControl';
import { ModelCardPopover } from './ModelCardPopover';
import { DEFAULT_CHAT_PREFS, type ChatPrefs } from '../../hooks/use-chat-prefs';
import StopRunMenu from './StopRunMenu';
import type { RunInfo } from '../../run-api';

const EMOJI = ['😊', '😂', '🥳', '👍', '🙏', '🤝', '🎉', '🔥', '💪', '🤔', '😴', '✅', '❤️', '🐑', '✨', '📌', '☕', '🌙', '👋', '🫡'];
const ComposerRunBeam = lazy(() => import('./ComposerRunBeam'));

function ComposerRunOverlay({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <ComposerRunBeam />
    </Suspense>
  );
}

function SendGlyph({ streaming }: { streaming: boolean }) {
  return (
    <AnimatePresence initial={false} mode="popLayout">
      <m.span
        key={streaming ? 'queue' : 'send'}
        data-motion="send-glyph"
        className="inline-flex"
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
        transition={{ duration: streaming ? 0.18 : 0.12, ease: EASE_SNAPPY }}
      >
        <IconSend />
      </m.span>
    </AnimatePresence>
  );
}

interface Props {
  top?: ReactNode;
  blocking?: ReactNode;
  details?: ReactNode;
  sessionKey?: string;
  composer: ChatComposerController;
  streaming: boolean;
  run?: RunInfo | null;
  onRunChanged: () => void;
  hasModels: boolean;
  sessionCost: number;
  models: import('../../types').ModelInfo[];
  modelLabel: string;
  selectedModelId?: string;
  onSelectModel?: (id: string) => void;
  chatPrefs?: ChatPrefs;
  onChatPrefsChange?: (patch: Partial<ChatPrefs>) => void;
  onStop: () => void;
  pendingInference?: { objective: string; rationale: string; confidence: number } | null;
  onConfirmInference?: (objective: string, acceptance: string) => void;
}

function ChatComposer({
  top,
  blocking,
  details,
  sessionKey,
  composer,
  streaming,
  run,
  onRunChanged,
  hasModels,
  sessionCost,
  models,
  modelLabel,
  selectedModelId,
  onSelectModel,
  onStop,
  pendingInference,
  onConfirmInference,
  chatPrefs = DEFAULT_CHAT_PREFS,
  onChatPrefsChange,
}: Props) {
  const commandListId = useId();
  const [modelOpen, setModelOpen] = useState(false);
  const commandsVisible = composer.cmdOpen && composer.matched.length > 0;
  const modelName = modelLabel || '未选择模型';
  return (
    <div
      data-testid="chat-composer"
      className="chat-composer-dock mx-auto flex w-full max-w-3xl min-w-0 shrink-0 flex-col gap-2.5 px-3 pt-2.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-8"
    >
      <ComposerTray
        top={top}
        blocking={blocking}
        details={details}
        sessionKey={sessionKey}
        streaming={streaming}
        composer={composer}
        pendingInference={pendingInference}
        onConfirmInference={onConfirmInference}
      />
      <ComposerQuoteBar composer={composer} />
      <div className="min-w-0">
        <Popover open={commandsVisible} onOpenChange={composer.setCmdOpen}>
          <PopoverAnchor asChild>
            <form
              className="chat-composer-form w-full min-w-0"
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes('Files')) event.preventDefault();
              }}
              onDrop={(event) => handleComposerDrop(composer, event)}
              onSubmit={(event) => {
                event.preventDefault();
                if (hasModels) composer.submit();
              }}
            >
              <AttachmentControls composer={composer} />
              <InputGroup className="surface-sheet chat-composer-card relative rounded-2xl border-border/70">
                <InputGroupTextarea
                  ref={composer.inputRef}
                  value={composer.input}
                  placeholder={
                    hasModels
                      ? streaming
                        ? '运行中，输入要补充的要求…（Enter 排队）'
                        : '跟 maharness 说点什么…（按 / 看命令）'
                      : '先去左下角「设置」里配一个模型吧'
                  }
                  rows={2}
                  aria-label="消息"
                  aria-controls={commandsVisible ? commandListId : undefined}
                  aria-activedescendant={commandsVisible ? `${commandListId}-${composer.matched[composer.cmdIdx]?.name}` : undefined}
                  onChange={(event) => {
                    composer.setInput(event.target.value);
                    composer.setCmdOpen(!streaming && event.target.value.startsWith('/'));
                    composer.setCmdIdx(0);
                  }}
                  onKeyDown={composer.onKeyDown}
                  onPaste={(event) => handleComposerPaste(composer, event)}
                  disabled={!hasModels}
                  className="chat-composer-input max-h-[min(12dvh,7rem)] min-h-14"
                />
                <InputGroupAddon align="block-end" className="chat-composer-bar justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <AgentModeControl />
                    <ModelCardPopover
                      open={modelOpen}
                      onOpenChange={setModelOpen}
                      models={models}
                      modelName={modelName}
                      disabled={!hasModels}
                      selectedModelId={selectedModelId}
                      onSelectModel={onSelectModel}
                      prefs={chatPrefs}
                      onPrefsChange={onChatPrefsChange}
                    />
                    {sessionCost > 0 && (
                      <span
                        className="hidden items-center gap-1.5 text-[12px] text-muted-foreground sm:inline-flex"
                        title={`本会话累计花费 ${money(sessionCost)}`}
                      >
                        <IconCoin size={12} />
                        {money(sessionCost)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Popover open={composer.emojiOpen} onOpenChange={composer.setEmojiOpen}>
                      <PopoverTrigger asChild>
                        <InputGroupButton
                          type="button"
                          data-testid="emoji-btn"
                          variant="ghost"
                          size="icon-sm"
                          className="chat-emoji-btn"
                          aria-label="表情"
                          title="表情"
                        >
                          😊
                        </InputGroupButton>
                      </PopoverTrigger>
                      <PopoverContent
                        data-testid="emoji-panel"
                        align="end"
                        side="top"
                        className="w-auto p-2"
                        role="dialog"
                        aria-label="表情"
                      >
                        <div className="grid grid-cols-7 gap-1">
                          {EMOJI.map((emoji) => (
                            <Button
                              key={emoji}
                              variant="ghost"
                              type="button"
                              size="icon-sm"
                              onClick={() => composer.setInput((value) => value + emoji)}
                              title={emoji}
                              aria-label={emoji}
                            >
                              {emoji}
                            </Button>
                          ))}
                        </div>
                      </PopoverContent>
                    </Popover>
                    <InputGroupButton
                      type="submit"
                      variant={streaming ? 'secondary' : 'default'}
                      data-testid={streaming ? 'queue-btn' : 'send-btn'}
                      size="icon-sm"
                      className="chat-send-btn"
                      disabled={!composer.canSubmit || !hasModels}
                      aria-label={streaming ? '排队补充' : '发送'}
                      title={streaming ? '排队补充，下一次模型调用前送达' : '发送'}
                    >
                      <SendGlyph streaming={streaming} />
                    </InputGroupButton>
                    {streaming && <StopRunMenu run={run} onChanged={onRunChanged} onStop={onStop} />}
                  </div>
                </InputGroupAddon>
                <ComposerRunOverlay active={streaming} />
              </InputGroup>
            </form>
          </PopoverAnchor>
          <PopoverContent
            align="start"
            side="top"
            className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-2rem)] p-0"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (event.target instanceof Node && composer.inputRef.current?.contains(event.target)) event.preventDefault();
            }}
          >
            <Command
              shouldFilter={false}
              value={composer.matched[composer.cmdIdx]?.name ?? ''}
              onValueChange={(name) =>
                composer.setCmdIdx(
                  Math.max(
                    0,
                    composer.matched.findIndex((command) => command.name === name),
                  ),
                )
              }
            >
              <CommandList id={commandListId}>
                <CommandGroup heading="斜杠命令">
                  {composer.matched.map((command) => (
                    <CommandItem
                      id={`${commandListId}-${command.name}`}
                      key={command.name}
                      value={command.name}
                      onSelect={() => composer.applyCommand(command)}
                    >
                      {command.source === 'builtin' ? <IconSettings /> : <IconPlugin />}
                      <span>
                        /{command.name}
                        {command.usage ? ` ${command.usage}` : ''}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">{command.description}</span>
                      <Badge variant="secondary">{command.source === 'builtin' ? '内置' : '插件'}</Badge>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
      <QueueHint composer={composer} streaming={streaming} />
      <ShortcutHints />
    </div>
  );
}

export default memo(ChatComposer);
