import { useEffect } from 'react';
import { Brain as IconBrain, Check as IconCheck, ChevronDown as IconChevronDown, Sparkles as IconSparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { ModelInfo } from '../../types';
import { REASONING_OPTIONS, contextOptionsFor, type ChatPrefs } from '../../hooks/use-chat-prefs';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  models: ModelInfo[];
  modelName: string;
  disabled?: boolean;
  selectedModelId?: string;
  onSelectModel?: (id: string) => void;
  prefs: ChatPrefs;
  onPrefsChange?: (patch: Partial<ChatPrefs>) => void;
}

function ChipRow({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-medium tracking-wide text-muted-foreground">{label}</span>
        {hint && <span className="truncate text-[10px] text-muted-foreground/80">{hint}</span>}
      </div>
      <div className="flex flex-wrap gap-1">{children}</div>
    </div>
  );
}

function Chip({ active, children, title, onClick }: { active: boolean; children: React.ReactNode; title?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'rounded-md border px-2 py-1 text-[11.5px] transition-colors',
        active
          ? 'border-primary/50 bg-primary/10 font-medium text-foreground'
          : 'border-transparent bg-secondary/60 text-muted-foreground hover:bg-secondary hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

function ModelList({
  models,
  selectedModelId,
  onSelectModel,
  onClose,
}: Pick<Props, 'models' | 'selectedModelId' | 'onSelectModel'> & { onClose: () => void }) {
  return (
    <Command>
      <CommandInput placeholder="搜索模型…" />
      <CommandList className="max-h-52">
        <CommandEmpty>没有匹配模型</CommandEmpty>
        <CommandGroup heading="模型">
          {models.map((model) => (
            <CommandItem
              key={model.id}
              value={`${model.label} ${model.model}`}
              onSelect={() => {
                onSelectModel?.(model.id);
                onClose();
              }}
            >
              <IconCheck className={cn('size-4', selectedModelId === model.id ? 'opacity-100' : 'opacity-0')} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{model.label}</span>
                <span className="truncate font-mono text-[11px] text-muted-foreground">{model.model}</span>
              </span>
              {model.reasoning && <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">思考</span>}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

function PreferencesPanel({ selected, prefs, onPrefsChange }: Pick<Props, 'prefs' | 'onPrefsChange'> & { selected?: ModelInfo }) {
  const contextOptions = contextOptionsFor(selected?.contextWindow);
  const reasoningDisabled = selected?.reasoning === false;
  const windowLabel = selected?.contextWindow ? `${Math.round(selected.contextWindow / 1000)}K` : '未知窗口';
  return (
    <div className="border-t border-border/70">
      <ChipRow label="思考强度" hint={reasoningDisabled ? '当前模型未声明思考能力' : '默认自动，随问题难度调整'}>
        {reasoningDisabled ? (
          <span className="py-0.5 text-[11.5px] text-muted-foreground">自动（不发送思考参数）</span>
        ) : (
          REASONING_OPTIONS.map((option) => (
            <Chip
              key={option.value}
              active={prefs.reasoningEffort === option.value}
              onClick={() => onPrefsChange?.({ reasoningEffort: option.value })}
            >
              {option.label}
            </Chip>
          ))
        )}
      </ChipRow>
      <div className="border-t border-border/60 px-3 py-2.5">
        <div className="mb-1.5 flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-medium tracking-wide text-muted-foreground">上下文</span>
          <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground/80">
            <IconSparkles className="size-3" />
            模型窗口 {windowLabel}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {contextOptions.map((option) => (
            <Chip
              key={option.value}
              active={prefs.contextPreset === option.value}
              title={option.value === 'auto' ? '自动跟随模型窗口与会话需要' : undefined}
              onClick={() => onPrefsChange?.({ contextPreset: option.value })}
            >
              {option.label}
            </Chip>
          ))}
        </div>
      </div>
      <p className="border-t border-border/60 px-3 py-2 text-[10.5px] leading-relaxed text-muted-foreground">
        只选三件事即可开聊：模型、思考强度、上下文。改动保存为默认值，其余参数自动处理。
      </p>
    </div>
  );
}

/** 模型卡：选模型 + 思考强度 + 上下文三件事在同一张卡里完成；其余参数沿用默认值。 */
export function ModelCardPopover({
  open,
  onOpenChange,
  models,
  modelName,
  disabled,
  selectedModelId,
  onSelectModel,
  prefs,
  onPrefsChange,
}: Props) {
  const selected = models.find((item) => item.id === selectedModelId);
  const contextAvailable = contextOptionsFor(selected?.contextWindow).some((option) => option.value === prefs.contextPreset);

  // 换到窗口更小的模型时，不留下越界的上下文档位。
  useEffect(() => {
    if (!open || contextAvailable || prefs.contextPreset === 'auto') return;
    onPrefsChange?.({ contextPreset: 'auto' });
  }, [open, contextAvailable, prefs.contextPreset, onPrefsChange]);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          role="combobox"
          aria-expanded={open}
          aria-label={`切换模型，当前${modelName}`}
          title="切换模型与思考强度"
          disabled={disabled || models.length === 0}
          className="chat-model-chip max-w-[min(50vw,16rem)] rounded-md px-2.5 text-[13px] text-muted-foreground hover:bg-secondary hover:text-foreground data-[state=open]:bg-secondary data-[state=open]:text-foreground"
        >
          <IconBrain data-icon="inline-start" />
          <span className="truncate">{modelName}</span>
          <IconChevronDown data-icon="inline-end" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-[min(92vw,21rem)] p-0">
        <ModelList models={models} selectedModelId={selectedModelId} onSelectModel={onSelectModel} onClose={() => onOpenChange(false)} />
        <PreferencesPanel selected={selected} prefs={prefs} onPrefsChange={onPrefsChange} />
      </PopoverContent>
    </Popover>
  );
}
