import type { ChatComposerController } from '../../hooks/useChatComposer';
import { AnimatePresence, m } from 'motion/react';
import { EASE_SNAPPY } from '../../motion/tokens';
import AttachmentControls from './AttachmentControls';
import ComposerQuoteBar from './ComposerQuoteBar';
import ComposerTray from './ComposerTray';
import QueueHint from './QueueHint';
import ShortcutHints from './ShortcutHints';
import { useId, useState, type ReactNode } from 'react';
import { money } from '../../voice';
import {
  Brain as IconBrain,
  Check as IconCheck,
  ChevronDown as IconChevronDown,
  Coins as IconCoin,
  Blocks as IconPlugin,
  ArrowUp as IconSend,
  Settings2 as IconSettings,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { AgentModeControl } from './AgentModeControl';
import StopRunMenu from './StopRunMenu';
import type { RunInfo } from '../../run-api';

const EMOJI = ['😊', '😂', '🥳', '👍', '🙏', '🤝', '🎉', '🔥', '💪', '🤔', '😴', '✅', '❤️', '🐑', '✨', '📌', '☕', '🌙', '👋', '🫡'];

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
  models: { id: string; label: string; model: string }[];
  modelLabel: string;
  selectedModelId?: string;
  onSelectModel?: (id: string) => void;
  onStop: () => void;
  pendingInference?: { objective: string; rationale: string; confidence: number } | null;
  onConfirmInference?: (objective: string, acceptance: string) => void;
}

export default function ChatComposer({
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
              onDrop={(event) => {
                if (event.dataTransfer.files.length) {
                  event.preventDefault();
                  void composer.uploadFiles(Array.from(event.dataTransfer.files));
                }
              }}
              onSubmit={(event) => {
                event.preventDefault();
                if (hasModels) composer.submit();
              }}
            >
              <AttachmentControls composer={composer} />
              <InputGroup className="surface-sheet chat-composer-card rounded-2xl border-border/70">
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
                  disabled={!hasModels}
                  className="chat-composer-input max-h-[min(12dvh,7rem)] min-h-14"
                />
                <InputGroupAddon align="block-end" className="chat-composer-bar justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <AgentModeControl />
                    <Popover open={modelOpen} onOpenChange={setModelOpen}>
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          role="combobox"
                          aria-expanded={modelOpen}
                          aria-label={`切换模型，当前${modelName}`}
                          title="切换模型"
                          disabled={!hasModels || models.length === 0}
                          className="chat-model-chip max-w-[min(50vw,16rem)] rounded-md px-2.5 text-[13px] text-muted-foreground hover:bg-secondary hover:text-foreground data-[state=open]:bg-secondary data-[state=open]:text-foreground"
                        >
                          <IconBrain data-icon="inline-start" />
                          <span className="truncate">{modelName}</span>
                          <IconChevronDown data-icon="inline-end" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="start" side="top" className="w-72 p-0">
                        <Command>
                          <CommandInput placeholder="搜索模型…" />
                          <CommandList>
                            <CommandEmpty>没有匹配模型</CommandEmpty>
                            <CommandGroup heading="模型">
                              {models.map((model) => (
                                <CommandItem
                                  key={model.id}
                                  value={`${model.label} ${model.model}`}
                                  onSelect={() => {
                                    onSelectModel?.(model.id);
                                    setModelOpen(false);
                                  }}
                                >
                                  <IconCheck className={cn('size-4', selectedModelId === model.id ? 'opacity-100' : 'opacity-0')} />
                                  <span className="flex min-w-0 flex-col">
                                    <span className="truncate font-medium">{model.label}</span>
                                    <span className="truncate font-mono text-[11px] text-muted-foreground">{model.model}</span>
                                  </span>
                                </CommandItem>
                              ))}
                            </CommandGroup>
                          </CommandList>
                        </Command>
                      </PopoverContent>
                    </Popover>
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
