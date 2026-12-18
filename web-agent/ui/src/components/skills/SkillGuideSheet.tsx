import { RefreshCw } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from '@/components/ui/code-block';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { SkillInfo, SkillUsageRow } from '../../types';
import { formatTime, skillMetaRows, SOURCE_LABEL } from './skills-utils';

interface Props {
  selected: SkillInfo | null;
  guide: string | null;
  guideError: string | null;
  usage: Record<string, SkillUsageRow>;
  onOpenChange: (open: boolean) => void;
  onReload: () => void;
}

function DossierMeta({ skill }: { skill: SkillInfo }) {
  const rows = skillMetaRows(skill);
  return (
    <section className="skills-dossier" aria-label="卷宗签">
      <div className="skills-dossier-head">
        <h3 className="skills-dossier-title">卷宗签</h3>
        <span className="skills-dossier-rule" aria-hidden="true" />
      </div>
      <dl className="skills-sheet-meta">
        {rows.map((row) => (
          <div className="skills-meta-item" key={row.key}>
            <dt>{row.label}</dt>
            <dd>
              {row.key === 'source' && <span className="skills-spine" data-source={skill.source} aria-hidden="true" />}
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function UsageCard({ usage }: { usage?: SkillUsageRow }) {
  return (
    <section className="skills-usage-card" aria-label="翻阅记录">
      <h3 className="skills-usage-title">翻阅记录</h3>
      {usage ? (
        <dl className="skills-usage-grid">
          <div>
            <dt>索引</dt>
            <dd>{usage.indexShown}</dd>
          </div>
          <div>
            <dt>读取</dt>
            <dd>{usage.reads}</dd>
          </div>
          <div>
            <dt>正文 tokens</dt>
            <dd>{usage.bodyTokens.toLocaleString('zh-CN')}</dd>
          </div>
          {usage.lastReadAt ? (
            <div>
              <dt>最近读取</dt>
              <dd>{formatTime(usage.lastReadAt)}</dd>
            </div>
          ) : null}
        </dl>
      ) : (
        <p className="skills-usage-none">尚未翻阅</p>
      )}
    </section>
  );
}

function ReaderSkeleton() {
  return (
    <div className="skills-reader-skeleton" aria-hidden="true">
      <span className="skills-reader-skel-line skills-reader-skel-line--sm" />
      <span className="skills-reader-skel-line skills-reader-skel-line--md" />
      <span className="skills-reader-skel-line skills-reader-skel-line--lg" />
      <span className="skills-reader-skel-line skills-reader-skel-line--md" />
    </div>
  );
}

function GuideReader({ guide, guideError }: { guide: string | null; guideError: string | null }) {
  if (guideError) {
    return (
      <Alert variant="destructive" className="skills-alert skills-alert--danger">
        <AlertTitle>指南读取失败</AlertTitle>
        <AlertDescription>{guideError}</AlertDescription>
      </Alert>
    );
  }
  if (guide === null) return <ReaderSkeleton />;
  return (
    <CodeBlock className="skills-reader">
      <CodeBlockHeader>
        <CodeBlockTitle>SKILL.md</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={guide} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap>{guide}</CodeBlockContent>
    </CodeBlock>
  );
}

export default function SkillGuideSheet({ selected, guide, guideError, usage, onOpenChange, onReload }: Props) {
  const row = selected ? usage[selected.name] : undefined;
  return (
    <Sheet open={selected !== null} onOpenChange={onOpenChange}>
      <SheetContent className="skills-hub skills-sheet w-full sm:max-w-xl">
        <SheetHeader className="skills-sheet-head">
          <p className="skills-eyebrow" aria-hidden="true">
            开卷阅稿
          </p>
          <SheetTitle className="skills-sheet-title">{selected?.name ?? '技能详情'}</SheetTitle>
          <SheetDescription className="skills-sheet-desc">
            {selected ? `${SOURCE_LABEL[selected.source]} · ${selected.description}` : '技能指南'}
          </SheetDescription>
        </SheetHeader>
        <ScrollArea className="skills-sheet-scroll min-h-0 flex-1">
          <div className="skills-sheet-body">
            {selected && <DossierMeta skill={selected} />}
            {selected && <UsageCard usage={row} />}
            <GuideReader guide={guide} guideError={guideError} />
            <Button type="button" variant="outline" size="sm" className="skills-reload-btn" disabled={!selected} onClick={onReload}>
              <RefreshCw data-icon="inline-start" aria-hidden="true" />
              重新读取指南
            </Button>
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
