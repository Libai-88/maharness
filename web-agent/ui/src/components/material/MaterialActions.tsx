import { toast } from 'sonner';
import { cn } from 'cn';
import { materialApi, type Material } from '../../material-api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

interface MaterialActionsProps {
  material: Material;
  embedded: boolean;
  onUse?: () => void;
  selectedChars: number;
}

/** 出处条：版式字标 + 路径 + 下载 / 引用按钮（嵌入时不显示出处字标与路径） */
export function MaterialActions({ material, embedded, onUse, selectedChars }: MaterialActionsProps) {
  return (
    <div className={cn('mat-actions flex flex-wrap items-center gap-2', embedded && 'mat-actions-embedded justify-end')}>
      {!embedded && (
        <Badge variant="secondary" className="mat-format">
          {material.format === 'pdf' ? 'PDF 原页' : '内容预览'}
        </Badge>
      )}
      {!embedded && <span className="mat-path min-w-0 flex-1 break-all">{material.path}</span>}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mat-download"
        onClick={() => void materialApi.download(material).catch((error) => toast.error(String(error)))}
      >
        下载文件
      </Button>
      {onUse && selectedChars > 0 && (
        <span className="mat-sel" aria-live="polite">
          已选 {selectedChars} 字
        </span>
      )}
      {onUse && (
        <Button type="button" size="sm" className="mat-use" onClick={onUse}>
          用此文件提问 / 引用选中文字
        </Button>
      )}
    </div>
  );
}
