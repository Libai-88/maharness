import { useState } from 'react';
import { Loader2, ScanSearch, Sparkles } from 'lucide-react';
import type { MemoryCandidateStatsWire, MemoryCandidateWire, MemoryFactWire } from '@/generated/contracts';
import type { MemoryExtractRequest } from '@/memory-governance-api';
import { CANDIDATE_STATUS_LABELS, type CandidateStatusFilter } from './memory-candidate-format';
import MemoryCandidateRow from './MemoryCandidateRow';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

interface Props {
  candidates: MemoryCandidateWire[];
  stats: MemoryCandidateStatsWire;
  facts: MemoryFactWire[];
  busy: boolean;
  onExtract: (input: MemoryExtractRequest) => Promise<boolean>;
  onAnalyze: () => Promise<boolean>;
  onPromote: (id: string) => Promise<boolean>;
  onReject: (id: string, reason?: string) => Promise<boolean>;
}

function ExtractPanel(props: {
  busy: boolean;
  text: string;
  autoPromote: boolean;
  problem: string | null;
  onTextChange: (value: string) => void;
  onAutoPromoteChange: (value: boolean) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <form
      data-testid="memory-extract-form"
      className="flex flex-col gap-3 rounded-xl border border-border/70 bg-muted/25 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="memory-extract-text">待抽取文本（每行一条用户消息）</Label>
        <Textarea
          id="memory-extract-text"
          rows={4}
          maxLength={4000}
          placeholder="例如：记住：周报默认周五下午发送&#10;以后回复都用中文，结论先行"
          value={props.text}
          disabled={props.busy}
          onChange={(event) => props.onTextChange(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">按行拆分后逐条运行规则抽取；已抽取过的同一消息不会重复创建候选，单次最多 4000 字。</p>
      </div>
      <div className="flex items-center gap-2">
        <Switch
          id="memory-extract-auto-promote"
          checked={props.autoPromote}
          disabled={props.busy}
          onCheckedChange={props.onAutoPromoteChange}
        />
        <Label htmlFor="memory-extract-auto-promote">抽取后自动晋升高置信且无冲突的候选</Label>
      </div>
      {props.problem && (
        <p className="text-sm text-destructive" role="alert">
          {props.problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={props.busy} onClick={props.onCancel}>
          取消
        </Button>
        <Button type="submit" size="sm" disabled={props.busy}>
          {props.busy ? <Loader2 className="animate-spin" /> : <Sparkles />}
          抽取候选
        </Button>
      </div>
    </form>
  );
}

function CandidateToolbar(props: {
  query: string;
  status: CandidateStatusFilter;
  busy: boolean;
  extractOpen: boolean;
  onQueryChange: (value: string) => void;
  onStatusChange: (value: CandidateStatusFilter) => void;
  onToggleExtract: () => void;
  onAnalyze: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-[180px] flex-1">
        <Input
          aria-label="搜索候选记忆"
          placeholder="搜索候选内容…"
          value={props.query}
          onChange={(event) => props.onQueryChange(event.target.value)}
        />
      </div>
      <Select value={props.status} onValueChange={(value) => props.onStatusChange(value as CandidateStatusFilter)}>
        <SelectTrigger aria-label="候选状态筛选" className="w-[132px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(CANDIDATE_STATUS_LABELS) as CandidateStatusFilter[]).map((value) => (
            <SelectItem key={value} value={value}>
              {CANDIDATE_STATUS_LABELS[value]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onAnalyze}>
        <ScanSearch />
        分析冲突
      </Button>
      <Button size="sm" variant={props.extractOpen ? 'secondary' : 'default'} disabled={props.busy} onClick={props.onToggleExtract}>
        <Sparkles />
        {props.extractOpen ? '收起抽取' : '从文本抽取'}
      </Button>
    </div>
  );
}

function CandidateList(props: {
  visible: MemoryCandidateWire[];
  stats: MemoryCandidateStatsWire;
  facts: MemoryFactWire[];
  busy: boolean;
  onPromote: (id: string) => Promise<boolean>;
  onReject: (id: string, reason?: string) => Promise<boolean>;
}) {
  if (props.visible.length === 0) {
    return (
      <Empty className="border border-dashed border-border/70">
        <EmptyHeader>
          <EmptyTitle>没有匹配的候选记忆</EmptyTitle>
          <EmptyDescription>
            {props.stats.total === 0 ? '在对话里说「记住：…」或点击「从文本抽取」生成第一条候选。' : '调整状态筛选或搜索关键词后再看。'}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {props.visible.map((candidate) => (
        <MemoryCandidateRow
          key={candidate.id}
          candidate={candidate}
          facts={props.facts}
          busy={props.busy}
          onPromote={props.onPromote}
          onReject={props.onReject}
        />
      ))}
    </ul>
  );
}

function CandidateCardHeader({ stats, shown }: { stats: MemoryCandidateStatsWire; shown: number }) {
  return (
    <CardHeader>
      <CardTitle>候选记忆队列 · {stats.pending} 条待审</CardTitle>
      <CardDescription>
        对话或手动文本先进入候选队列，经查重与语义冲突预检后再晋升；晋升时遇到已有记忆冲突会互链，自动晋升则保持待审。当前共保存{' '}
        {stats.total} 条候选记录
        {stats.total > shown ? `，列表显示最近 ${shown} 条` : ''}。
      </CardDescription>
    </CardHeader>
  );
}

async function submitExtraction(
  text: string,
  autoPromote: boolean,
  onExtract: (input: MemoryExtractRequest) => Promise<boolean>,
): Promise<string | boolean> {
  const trimmed = text.trim();
  if (!trimmed) return '请填写待抽取文本';
  if (trimmed.length > 4000) return '待抽取文本不能超过 4000 字';
  return onExtract({ text: trimmed, autoPromote });
}

/** 记忆候选队列：规则抽取、语义冲突分析与人工晋升/拒绝。 */
export default function MemoryCandidatesCard({ candidates, stats, facts, busy, onExtract, onAnalyze, onPromote, onReject }: Props) {
  const [status, setStatus] = useState<CandidateStatusFilter>('pending');
  const [query, setQuery] = useState('');
  const [extractOpen, setExtractOpen] = useState(false);
  const [text, setText] = useState('');
  const [autoPromote, setAutoPromote] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const needle = query.trim().toLowerCase();
  const visible = candidates
    .filter((candidate) => status === 'all' || candidate.status === status)
    .filter((candidate) => !needle || candidate.text.toLowerCase().includes(needle));

  const submitExtract = async () => {
    const result = await submitExtraction(text, autoPromote, onExtract);
    if (typeof result === 'string') return setProblem(result);
    setProblem(null);
    if (result) {
      setText('');
      setAutoPromote(false);
      setExtractOpen(false);
    }
  };

  return (
    <Card data-testid="memory-candidates-card">
      <CandidateCardHeader stats={stats} shown={candidates.length} />
      <CardContent className="flex flex-col gap-3">
        <CandidateToolbar
          query={query}
          status={status}
          busy={busy}
          extractOpen={extractOpen}
          onQueryChange={setQuery}
          onStatusChange={setStatus}
          onToggleExtract={() => {
            setProblem(null);
            setExtractOpen((open) => !open);
          }}
          onAnalyze={() => void onAnalyze()}
        />
        {extractOpen && (
          <ExtractPanel
            busy={busy}
            text={text}
            autoPromote={autoPromote}
            problem={problem}
            onTextChange={setText}
            onAutoPromoteChange={setAutoPromote}
            onCancel={() => {
              setProblem(null);
              setExtractOpen(false);
            }}
            onSubmit={() => void submitExtract()}
          />
        )}
        <CandidateList visible={visible} stats={stats} facts={facts} busy={busy} onPromote={onPromote} onReject={onReject} />
      </CardContent>
    </Card>
  );
}
