import { memo, useEffect, useState } from 'react';
import { AGENT_NAME, toolDisplayName, describeToolOutcome, stepLine, tidySentence, toolOutcomeText } from '../../voice';
import type { ChatPart } from '../../chat/model';
import { argsSummary, fmtMs, summarizeActivity, type ActivityPart } from '../../chat/activity';
import { isSubagentTool, subagentLabel, type ToolStep } from '../../types';
import {
  Brain as IconBrain,
  Check as IconCheck,
  ChevronRight as IconChevronRight,
  Eye as IconEye,
  Paperclip as IconPaperclip,
  UsersRound as IconParallel,
  Bot as IconRobot,
  TriangleAlert as IconWarn,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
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

function ToolDetails({ tool, output, failed }: { tool: ToolStep; output: string; failed: boolean }) {
  return (
    <TraceCollapsibleContent className="flex flex-col gap-2">
      {output && (
        <CodeBlock size="sm" variant={failed ? 'destructive' : 'default'}>
          <CodeBlockContent wrap className="max-h-64">
            {output}
          </CodeBlockContent>
        </CodeBlock>
      )}
      {tool.stored && (
        <Badge variant="secondary" className="w-fit">
          <IconPaperclip />
          完整结果已存入结果存储，可无副作用重读
        </Badge>
      )}
      {tool.evidence?.length ? (
        <div className="flex flex-wrap gap-2" data-testid="tool-evidence">
          {tool.evidence.map((item) => (
            <Badge key={`${item.kind}|${item.ref ?? item.label}|${item.label}`} variant="outline" className="max-w-full gap-1">
              <IconPaperclip />
              <span className="truncate" title={item.ref ?? item.label}>
                {item.label}
              </span>
              {item.ref && item.ref !== item.label ? (
                <span className="truncate font-mono text-muted-foreground" title={item.ref}>
                  {item.ref}
                </span>
              ) : null}
            </Badge>
          ))}
        </div>
      ) : null}
      {tool.warnings?.length ? (
        <div className="flex flex-col gap-1" data-testid="tool-warnings">
          {tool.warnings.map((warning) => (
            <div
              key={`${warning.kind}|${warning.label}|${warning.preview}`}
              className="flex items-start gap-2 text-xs text-amber-600 dark:text-amber-400"
            >
              <IconWarn className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {warning.kind === 'prompt-injection' ? '提示注入风险' : '敏感信息'}：{warning.label}
                <code className="ml-1 text-muted-foreground">{warning.preview}</code>
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </TraceCollapsibleContent>
  );
}

type ToolState = 'running' | 'error' | 'done';

function toolState(running: boolean, failed: boolean): ToolState {
  return running ? 'running' : failed ? 'error' : 'done';
}

function toolLineStatus(state: ToolState): 'running' | 'error' | undefined {
  return state === 'done' ? undefined : state;
}

function durationSuffix(tool: ToolStep): string {
  return tool.durationMs !== undefined ? ` · ${fmtMs(tool.durationMs)}` : '';
}

function hasToolDetails(tool: ToolStep, output: string): boolean {
  return Boolean(output || tool.stored || tool.evidence?.length || tool.warnings?.length);
}

function ToolStatusIcon({ running, failed }: { running: boolean; failed: boolean }) {
  return <TraceIcon>{running ? <Spinner /> : failed ? <IconWarn /> : <IconCheck />}</TraceIcon>;
}

const ToolTrace = memo(function ToolTrace({ tool }: { tool: ToolStep }) {
  const running = tool.status === 'running';
  const failed = tool.status === 'error' || tool.ok === false;
  const statusText = toolOutcomeText(tool);
  const output = tool.summary ? describeToolOutcome(tool.name, tool.summary, !failed) : '';
  const state = toolState(running, failed);
  const line = (
    <TraceLine status={toolLineStatus(state)}>
      <ToolStatusIcon running={running} failed={failed} />
      <TraceTitle title={tool.name}>{toolDisplayName(tool.name)}</TraceTitle>
      {tool.args ? (
        <TraceDescription className="hidden max-w-48 truncate sm:block" title={argsSummary(tool.args)}>
          {argsSummary(tool.args)}
        </TraceDescription>
      ) : null}
      <TraceDescription>
        {statusText}
        {durationSuffix(tool)}
      </TraceDescription>
    </TraceLine>
  );
  if (!hasToolDetails(tool, output)) {
    return (
      <div data-testid="tool-step" data-status={state}>
        {line}
      </div>
    );
  }
  return (
    <TraceCollapsible data-testid="tool-step" data-status={state} defaultOpen={running || failed}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <ToolDetails tool={tool} output={output} failed={failed} />
    </TraceCollapsible>
  );
});

function subagentObjective(tool: ToolStep): string {
  try {
    const args = (tool.args ?? {}) as { objective?: string; target?: string };
    const text = String(args.objective ?? args.target ?? '').trim();
    return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  } catch {
    return '';
  }
}

function memberBubble(tool: ToolStep, objective: string, running: boolean): string {
  if (running) return objective || '正在忙…';
  if (tool.summary) return stepLine(tool);
  return objective || (tool.ok === false ? '这事儿我没办成' : '办好了');
}

function memberState(tool: ToolStep, running: boolean): ToolState {
  return running ? 'running' : tool.ok === false ? 'error' : 'done';
}

function memberStatusText(state: ToolState): string {
  return state === 'running' ? '正在做' : state === 'error' ? '没办成' : '已完成';
}

function MemberGateIcon({ name }: { name: string }) {
  return (
    <TraceIcon>
      {name === 'run_review' ? <IconEye size={13} /> : name === 'run_parallel' ? <IconParallel size={13} /> : <IconRobot size={13} />}
    </TraceIcon>
  );
}

function MemberProgress({ progress }: { progress?: { total: number; done: number; failed: number; running: string[] } }) {
  if (!progress || progress.total <= 0) return null;
  return (
    <div className="flex max-w-[260px] flex-col gap-1.5">
      <Progress value={Math.round(((progress.done + progress.failed) / progress.total) * 100)} />
      <span className="text-[11px] text-muted-foreground">
        {progress.done + progress.failed}/{progress.total} 交回
        {progress.failed > 0 ? ` · ${progress.failed} 没成` : ''}
        {progress.running[0] ? ` · 正在做：${tidySentence(progress.running[0], 18)}` : ''}
      </span>
    </div>
  );
}

export const MemberSpeech = memo(function MemberSpeech({
  tool,
  progress,
}: {
  tool: ToolStep;
  progress?: { total: number; done: number; failed: number; running: string[] };
}) {
  const [userOpen, setUserOpen] = useState<boolean | undefined>();
  const label = subagentLabel(tool.name, tool.args) ?? tool.name;
  const running = tool.status === 'running';
  const failed = tool.ok === false;
  const state = memberState(tool, running);
  const objective = subagentObjective(tool);
  const detail = argsSummary(tool.args);
  const bubble = memberBubble(tool, objective, running);

  return (
    <TraceCollapsible data-testid="subagent-step" data-status={state} open={userOpen ?? (running || failed)} onOpenChange={setUserOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine status={toolLineStatus(state)}>
          <MemberGateIcon name={tool.name} />
          <TraceTitle>{label}</TraceTitle>
          <TraceDescription>
            {memberStatusText(state)}
            {durationSuffix(tool)}
          </TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2 whitespace-pre-wrap">
        <p>{bubble}</p>
        {running && <MemberProgress progress={progress} />}
        {!running && failed && (
          <span className="inline-flex items-center gap-1 text-destructive">
            <IconWarn size={11} />
            没办成
          </span>
        )}
        {!running && detail && (
          <CodeBlock size="sm">
            <CodeBlockContent wrap className="max-h-64">
              {detail}
            </CodeBlockContent>
          </CodeBlock>
        )}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
});

function ReasoningTrace({ part }: { part: Extract<ChatPart, { kind: 'reasoning' }> }) {
  const [open, setOpen] = useState(false);

  return (
    <TraceCollapsible open={open} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine status={part.streaming ? 'running' : undefined}>
          <TraceIcon>{part.streaming ? <Spinner className="size-3.5" /> : <IconBrain />}</TraceIcon>
          <TraceTitle>{part.streaming ? '正在思考' : '思考过程'}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <ScrollArea role="region" aria-label="思考详情" className="max-h-48 [&_[data-slot=scroll-area-viewport]]:max-h-48">
          <div className="pr-4 whitespace-pre-wrap">{part.text}</div>
        </ScrollArea>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function NarrationTrace({ part }: { part: Extract<ChatPart, { kind: 'narration' }> }) {
  const [open, setOpen] = useState(false);

  return (
    <TraceCollapsible open={open} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine status={part.streaming ? 'running' : undefined}>
          <TraceIcon>
            <IconBrain size={13} />
          </TraceIcon>
          <TraceTitle>{part.streaming ? `${AGENT_NAME}边想边做` : `${AGENT_NAME}当时在想`}</TraceTitle>
          <TraceDescription>{part.paragraphs.length} 段</TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2">
        {part.paragraphs.map((paragraph) => (
          <p key={`${paragraph.length}:${paragraph.slice(0, 40)}`} className="text-xs leading-relaxed">
            {paragraph}
          </p>
        ))}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function ActivityRow({
  part,
  squad,
}: {
  part: ActivityPart;
  squad?: { total: number; done: number; failed: number; running: Record<string, string> };
}) {
  if (part.kind === 'narration') return <NarrationTrace part={part} />;
  if (part.kind === 'reasoning') return <ReasoningTrace part={part} />;
  if (isSubagentTool(part.tool.name))
    return (
      <MemberSpeech
        tool={part.tool}
        progress={
          part.tool.name === 'run_parallel' && squad && squad.total > 0
            ? { total: squad.total, done: squad.done, failed: squad.failed, running: Object.values(squad.running) }
            : undefined
        }
      />
    );
  return <ToolTrace tool={part.tool} />;
}

function ActivityRows({
  activities,
  squad,
}: {
  activities: ActivityPart[];
  squad?: { total: number; done: number; failed: number; running: Record<string, string> };
}) {
  return (
    <Trace>
      {activities.map((part) => (
        <ActivityRow key={part.id} part={part} squad={squad} />
      ))}
    </Trace>
  );
}

export function ActivityLog({
  parts,
  streaming,
  hasFinalText,
  verificationStatus,
  squad,
}: {
  parts: ChatPart[];
  streaming: boolean;
  hasFinalText: boolean;
  verificationStatus?: 'verified' | 'partial' | 'failed';
  squad?: { total: number; done: number; failed: number; running: Record<string, string> };
}) {
  const summary = summarizeActivity(parts, { streaming, hasFinalText, verificationStatus });
  const activities = parts.filter(
    (part): part is ActivityPart => part.kind === 'narration' || part.kind === 'reasoning' || part.kind === 'tool',
  );
  const [manualExpanded, setManualExpanded] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (summary.defaultExpanded) setManualExpanded(undefined);
  }, [summary.defaultExpanded]);
  if (activities.length === 0) return null;
  if (!summary.shouldFold) return <ActivityRows activities={activities} squad={squad} />;
  const expanded = manualExpanded ?? summary.defaultExpanded;
  const latest = summary.latest;
  return (
    <div data-testid="activity-log" data-folded={!expanded} data-steps={summary.steps}>
      <button
        type="button"
        data-testid="activity-summary"
        aria-expanded={expanded}
        onClick={() => setManualExpanded(!expanded)}
        className="group flex w-fit max-w-full min-w-0 cursor-pointer flex-wrap items-center gap-x-2 gap-y-0.5 rounded-full px-2 py-1 text-left text-[13px] text-muted-foreground outline-none transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <IconChevronRight className={cn('size-4 shrink-0 transition-transform duration-200 ease-out', expanded && 'rotate-90')} />
        <span className="font-medium text-foreground/80">{expanded ? '收起处理过程' : summary.headline}</span>
        <span className="hidden text-[12px] sm:inline">{summary.detail}</span>
      </button>
      {!expanded && streaming && latest && (
        <Trace className="mt-1">
          <TraceLine status={latest.status === 'error' ? 'error' : 'running'}>
            <TraceIcon>{latest.status === 'error' ? <IconWarn /> : <Spinner />}</TraceIcon>
            <TraceTitle title={latest.title}>{latest.title}</TraceTitle>
          </TraceLine>
        </Trace>
      )}
      {expanded && <ActivityRows activities={activities} squad={squad} />}
    </div>
  );
}
