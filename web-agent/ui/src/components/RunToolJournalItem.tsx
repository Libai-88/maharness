// ui/src/components/RunToolJournalItem.tsx —— 单条工具执行记录：详情展开与分页结果读取。
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { stripTerminalControls } from '../lib/terminal-controls';
import { runsApi, type RunTool } from '../run-api';
import { toolStatusLabel } from '../run-status';
import { formatToolDuration, formatToolTime, toolDurationMs } from '../run-tool-journal';
import { TOOL_FAILURE_OUTCOME_LABELS, TOOL_OUTCOME_LABELS, TOOL_SIDE_EFFECT_LABELS } from '../run-tool-journal-labels';

interface ResultPage {
  toolId: string;
  content: string;
  nextOffset?: number;
}

function useToolResultReader(runId: string, toolId: string) {
  const [result, setResult] = useState<ResultPage>();
  const [readingId, setReadingId] = useState<string>();
  const generation = useRef(0);
  useEffect(() => {
    return () => {
      generation.current++;
    };
  }, []);
  const readResult = async (offset = 0) => {
    const current = generation.current;
    setReadingId(toolId);
    try {
      const page = await runsApi.result(runId, toolId, offset);
      if (generation.current !== current) return;
      setResult((previous) => ({
        toolId,
        content: (offset && previous?.toolId === toolId ? previous.content : '') + page.content,
        nextOffset: page.nextOffset,
      }));
    } catch (error) {
      if (generation.current === current) toast.error(String(error));
    } finally {
      if (generation.current === current) setReadingId(undefined);
    }
  };
  return { result, reading: readingId === toolId, readResult };
}

function ToolJournalSummary({ tool, duration }: { tool: RunTool; duration: number | undefined }) {
  return (
    <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-sm">
      <Badge variant="outline">{toolStatusLabel(tool.status)}</Badge>
      <span className="font-medium">
        {tool.name}
        {tool.version ? ` · v${tool.version}` : ''}
      </span>
      <span className="text-xs text-muted-foreground">{formatToolDuration(duration)}</span>
      {tool.sideEffect && <Badge variant="secondary">{TOOL_SIDE_EFFECT_LABELS[tool.sideEffect] ?? tool.sideEffect}</Badge>}
      <span className="min-w-0 flex-1 basis-48 truncate text-xs text-muted-foreground" title={tool.argsSummary}>
        {tool.argsSummary || '（无参数摘要）'}
      </span>
    </summary>
  );
}

function ToolJournalMeta({ tool, duration }: { tool: RunTool; duration: number | undefined }) {
  return (
    <>
      <p className="break-all">
        <span className="text-muted-foreground">调用 ID：</span>
        <code>{tool.id}</code>
      </p>
      <p className="break-all">
        <span className="text-muted-foreground">版本：</span>
        {tool.version ?? '未记录'}
      </p>
      <p className="break-all">
        <span className="text-muted-foreground">开始：</span>
        {formatToolTime(tool.startedAt)}
        <span className="text-muted-foreground"> · 结束：</span>
        {formatToolTime(tool.finishedAt)}
        <span className="text-muted-foreground"> · 耗时：</span>
        {formatToolDuration(duration)}
      </p>
      <p className="break-all">
        <span className="text-muted-foreground">声明副作用：</span>
        {tool.sideEffect ? (TOOL_SIDE_EFFECT_LABELS[tool.sideEffect] ?? tool.sideEffect) : '未声明'}
        <span className="text-muted-foreground"> · 实际结果：</span>
        {tool.sideEffectOutcome ? (TOOL_OUTCOME_LABELS[tool.sideEffectOutcome] ?? tool.sideEffectOutcome) : '未记录'}
      </p>
      <div>
        <p className="text-muted-foreground">参数摘要：</p>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动参数区需要键盘聚焦才能滚动 */}
        <pre tabIndex={0} className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/40 p-2">
          {stripTerminalControls(tool.argsSummary || '（空）')}
        </pre>
      </div>
      {tool.failure && (
        <p role="note" className="break-all rounded border border-destructive/30 bg-destructive/5 p-2">
          失败信息：错误码：{tool.failure.code} · 副作用：{TOOL_FAILURE_OUTCOME_LABELS[tool.failure.outcome] ?? tool.failure.outcome} ·{' '}
          {tool.failure.retryable ? '可按策略重试' : '不可自动重试'}
        </p>
      )}
    </>
  );
}

function ToolJournalResultBlock({ result, reading, onNextPage }: { result: ResultPage; reading: boolean; onNextPage: () => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-muted-foreground">完整结果：</p>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动结果区需要键盘聚焦才能滚动 */}
      <pre tabIndex={0} className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/40 p-2">
        {stripTerminalControls(result.content)}
      </pre>
      {result.nextOffset !== undefined && (
        <Button size="sm" variant="outline" disabled={reading} onClick={onNextPage}>
          读取下一页
        </Button>
      )}
    </div>
  );
}

export default function RunToolJournalItem({ runId, tool }: { runId: string; tool: RunTool }) {
  const duration = toolDurationMs(tool);
  const { result, reading, readResult } = useToolResultReader(runId, tool.id);
  const resultOpen = result?.toolId === tool.id;
  return (
    <details className="rd-tool-item min-w-0" data-testid="tool-journal-item">
      <ToolJournalSummary tool={tool} duration={duration} />
      <div className="mt-2 flex min-w-0 flex-col gap-1.5 border-t border-border/60 pt-2 text-xs">
        <ToolJournalMeta tool={tool} duration={duration} />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={reading || tool.status === 'started'} onClick={() => void readResult()}>
            {reading ? '正在读取…' : '读取完整结果'}
          </Button>
          {tool.status === 'started' && <span className="text-muted-foreground">工具尚未结束，暂不能读取结果</span>}
        </div>
        {resultOpen && result && (
          <ToolJournalResultBlock result={result} reading={reading} onNextPage={() => void readResult(result.nextOffset ?? 0)} />
        )}
      </div>
    </details>
  );
}
