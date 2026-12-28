import type { ChatComposerController } from '../../hooks/useChatComposer';
import { Button } from '@/components/ui/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Questionnaire } from '@shadcn/react/questionnaire';

interface PendingInference {
  objective: string;
  rationale: string;
  confidence: number;
}

function AcceptanceField({ composer, streaming }: { composer: ChatComposerController; streaming: boolean }) {
  return (
    <Questionnaire.Item name="acceptance" required className="flex flex-col gap-2">
      <Questionnaire.Title className="text-sm font-medium">验收条件</Questionnaire.Title>
      <Questionnaire.Description className="text-sm text-muted-foreground">
        写清产物、必须包含的内容或其他可检查的完成标准。
      </Questionnaire.Description>
      <Questionnaire.Input
        aria-label="验收条件"
        aria-keyshortcuts="Control+Enter Meta+Enter"
        value={composer.inferenceAcceptance}
        onChange={(event) => composer.setInferenceAcceptance(event.target.value)}
        placeholder="例如：生成 report.md，并在文件中包含结论"
        disabled={streaming}
        className="h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm"
      />
      <Questionnaire.Error className="text-xs text-destructive" />
    </Questionnaire.Item>
  );
}

function submitInference(
  pendingInference: PendingInference,
  composer: ChatComposerController,
  streaming: boolean,
  onConfirmInference?: (objective: string, acceptance: string) => void,
) {
  if (!streaming && composer.inferenceAcceptance.trim()) onConfirmInference?.(pendingInference.objective, composer.inferenceAcceptance);
}

function InferenceForm({
  pendingInference,
  composer,
  streaming,
  onConfirmInference,
}: {
  pendingInference: PendingInference;
  composer: ChatComposerController;
  streaming: boolean;
  onConfirmInference?: (objective: string, acceptance: string) => void;
}) {
  return (
    <Questionnaire.Root
      items={[{ name: 'acceptance', required: true }]}
      defaultItem="acceptance"
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        submitInference(pendingInference, composer, streaming, onConfirmInference);
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-4">
        <Questionnaire.Progress className="sr-only" />
        <p className="text-sm text-muted-foreground">
          {pendingInference.rationale} · 置信度 {Math.round(pendingInference.confidence * 100)}%
        </p>
        <AcceptanceField composer={composer} streaming={streaming} />
        <p className="text-[11px] text-muted-foreground">按 Esc 关闭并返回触发按钮 · 按 Ctrl/⌘ + Enter 确认并执行</p>
      </div>
      <SheetFooter>
        <Questionnaire.Submit
          data-testid="task-confirm-submit"
          aria-keyshortcuts="Enter Control+Enter Meta+Enter"
          disabled={!composer.inferenceAcceptance.trim() || streaming}
          render={<Button />}
        >
          确认并执行
        </Questionnaire.Submit>
      </SheetFooter>
    </Questionnaire.Root>
  );
}

function InferenceAcceptanceSheet({
  pendingInference,
  composer,
  streaming,
  onConfirmInference,
}: {
  pendingInference: PendingInference;
  composer: ChatComposerController;
  streaming: boolean;
  onConfirmInference?: (objective: string, acceptance: string) => void;
}) {
  return (
    <SheetContent
      data-testid="task-confirm-sheet"
      className="gap-0 sm:max-w-md"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        const input = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement>('input');
        input?.focus();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || !(event.ctrlKey || event.metaKey) || event.key !== 'Enter') return;
        event.preventDefault();
        submitInference(pendingInference, composer, streaming, onConfirmInference);
      }}
    >
      <SheetHeader className="pr-12">
        <SheetTitle>补充任务验收条件</SheetTitle>
        <SheetDescription>{pendingInference.objective}</SheetDescription>
      </SheetHeader>
      <InferenceForm
        pendingInference={pendingInference}
        composer={composer}
        streaming={streaming}
        onConfirmInference={onConfirmInference}
      />
    </SheetContent>
  );
}

export default function PendingInferenceCard({
  pendingInference,
  composer,
  streaming,
  onConfirmInference,
}: {
  pendingInference: PendingInference;
  composer: ChatComposerController;
  streaming: boolean;
  onConfirmInference?: (objective: string, acceptance: string) => void;
}) {
  return (
    <Sheet key={pendingInference.objective}>
      <Item variant="outline" data-testid="task-confirm-card">
        <ItemContent className="min-w-0">
          <ItemTitle>待补充验收条件</ItemTitle>
          <ItemDescription>{pendingInference.objective}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <SheetTrigger asChild>
            <Button variant="secondary" size="sm">
              补充验收条件
            </Button>
          </SheetTrigger>
        </ItemActions>
      </Item>
      <InferenceAcceptanceSheet
        pendingInference={pendingInference}
        composer={composer}
        streaming={streaming}
        onConfirmInference={onConfirmInference}
      />
    </Sheet>
  );
}
