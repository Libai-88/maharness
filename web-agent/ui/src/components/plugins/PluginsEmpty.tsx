import { Button } from '@/components/ui/button';

interface Props {
  keyword: string;
  onClear: () => void;
}

export default function PluginsEmpty({ keyword, onClear }: Props) {
  return (
    <div className="plugins-empty" data-testid="plugins-empty">
      <div className="plugins-empty-pegs" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <p className="plugins-empty-title">{keyword ? '没有匹配的插件' : '暂无插件'}</p>
      <p className="plugins-empty-desc">{keyword ? `没有找到「${keyword}」，换个关键词试试。` : '插件加载后会显示在这里。'}</p>
      {keyword && (
        <Button type="button" variant="outline" size="sm" className="plugins-empty-clear" onClick={onClear}>
          清空搜索
        </Button>
      )}
    </div>
  );
}
