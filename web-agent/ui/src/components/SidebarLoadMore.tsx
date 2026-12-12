import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function SidebarLoadMore({ loading, onLoad }: { loading?: boolean; onLoad?: () => void }) {
  return (
    <div className="px-2 pt-1">
      <Button variant="ghost" size="sm" className="w-full justify-center text-muted-foreground" onClick={onLoad} disabled={loading}>
        {loading ? <Loader2 className="animate-spin" data-icon="inline-start" /> : null}
        {loading ? '加载中…' : '加载更多会话'}
      </Button>
    </div>
  );
}
