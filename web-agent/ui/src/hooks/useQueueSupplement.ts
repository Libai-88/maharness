import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';

export function useQueueSupplement({
  streaming,
  activeRunId,
  onQueueSupplement,
}: {
  streaming: boolean;
  activeRunId?: string;
  onQueueSupplement?: (text: string) => Promise<unknown>;
}) {
  const [queueing, setQueueing] = useState(false);
  const [queuedNotice, setQueuedNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!streaming) setQueuedNotice(null);
  }, [streaming]);
  const queueMode = streaming && !!activeRunId && !!onQueueSupplement;
  const enqueue = useCallback(
    async (queued: string) => {
      if (!onQueueSupplement || queueing) return false;
      setQueueing(true);
      try {
        await onQueueSupplement(queued);
        const notice = '已排队，将在下一次模型调用前送达';
        setQueuedNotice(notice);
        toast.success(notice);
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        setQueueing(false);
      }
    },
    [onQueueSupplement, queueing],
  );
  return { queueMode, queueing, queuedNotice, enqueue };
}
