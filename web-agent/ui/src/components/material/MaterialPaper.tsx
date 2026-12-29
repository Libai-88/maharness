import type { DocumentContent } from '../../material-api';
import { Button } from '@/components/ui/button';
import { MaterialBlock } from './MaterialBlock';
import { OrphanComments } from './BlockExtras';
import { markContinuations, readProgress } from './material-utils';

/** 页边朱批：左缘琥珀条 + 暖色 wash，无图标 */
export function MaterialWarnings({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return (
    <div className="mat-warnings flex flex-col gap-1.5">
      {warnings.map((warning) => (
        <p key={warning} className="mat-warn">
          {warning}
        </p>
      ))}
    </div>
  );
}

/** 引文笺纸面：连续引文块 + 续页虚线（含已读进度线） */
export function MaterialPaper({ content, loading, onMore }: { content: DocumentContent; loading: boolean; onMore: () => void }) {
  const continuations = markContinuations(content.blocks);
  const progress = readProgress(content.blocks.length, content.total);
  return (
    <>
      {content.warnings.length > 0 && <MaterialWarnings warnings={content.warnings} />}
      <div className="mat-blocks">
        {content.blocks.map((block, index) => (
          <MaterialBlock key={block.id} block={block} continuation={continuations[index]} />
        ))}
      </div>
      <OrphanComments comments={content.annotations ?? []} />
      {content.nextOffset !== undefined && (
        <div className="mat-more">
          <div className="mat-more-meter" aria-hidden="true">
            <span className="mat-more-ratio">
              {content.blocks.length} / {content.total}
            </span>
            <span className="mat-more-track">
              <span className="mat-more-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
            </span>
          </div>
          <div className="mat-more-rule">
            <span className="mat-more-dash" aria-hidden="true" />
            <Button type="button" variant="outline" size="sm" className="mat-more-btn" disabled={loading} onClick={onMore}>
              {loading ? '读取中…' : `继续读取（已显示 ${content.blocks.length} / ${content.total} 块）`}
            </Button>
            <span className="mat-more-dash" aria-hidden="true" />
          </div>
        </div>
      )}
    </>
  );
}
